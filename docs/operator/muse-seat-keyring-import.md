# Muse seat keyring import (operator runbook)

The muse provider runs on an enrolled seat, not an API key. cv never enrolls,
logs in or runs OAuth. The seat is enrolled offline on the operator
workstation, then copied once into the `transpose-cv-seat-keyring` PVC.
Secret values are never printed, logged or committed.

## Contract

- Keyring directory in the pod: `/keyring/runtime` (`SENTROPIC_LLM_MESH_KEYRING_DIR`),
  exactly `0700`, files `0600` (normalized by the `seat-keyring-perms` init container).
- Master key: 32 bytes, 64 hex chars. `llm-mesh-enroll` 0.38.13 requires
  `--keyring-key-env <NAME>`. On the operator workstation it lives in the repo
  `.env` (gitignored) as `CV_MUSE_KEYRING_KEY`. In the cluster it is the
  Secret `transpose-cv-seat-keyring-key`, key `SENTROPIC_LLM_MESH_KEYRING_KEY`,
  exposed to the api under that name (`optional: true`). Never printed.
- Routing subject: `LLM_SEAT_OWNER_SCOPE_REF=tenant-cv:transposition`,
  `LLM_SEAT_PRINCIPAL_REF=cv-api` (`k8s/config.yaml`).
- One writer: the single api replica (`replicas: 1`, `Recreate`, RWO PVC).
  The llm-mesh custodian refreshes the muse grant in place.
- One refresh holder per grant: the seat is a dedicated PROD device login,
  never a copy of a workstation `muse` CLI grant.
- Until an active muse account exists for the owner scope, muse is not listed
  by `GET /api/models`; the other providers are unaffected.

## 1. Enroll (operator workstation)

`@sentropic/llm-mesh` >= 0.38.11. The owner approves the device login.

```sh
# once: generate the master key into .env without printing it
node -e 'require("fs").appendFileSync(".env","CV_MUSE_KEYRING_KEY="+require("crypto").randomBytes(32).toString("hex")+"\n")'
export CV_MUSE_KEYRING_KEY="$(grep '^CV_MUSE_KEYRING_KEY=' .env | cut -d= -f2-)"
E="npx -y -p @sentropic/llm-mesh@0.38.13 llm-mesh-enroll"
install -d -m 0700 ~/.sentropic/cv-muse-keyring
$E enroll --provider muse-code --keyring-dir ~/.sentropic/cv-muse-keyring \
  --owner-scope tenant-cv:transposition --label "CV Transposition PROD 1" \
  --keyring-key-env CV_MUSE_KEYRING_KEY
$E list --keyring-dir ~/.sentropic/cv-muse-keyring --keyring-key-env CV_MUSE_KEYRING_KEY
$E probe --provider muse-code --keyring-dir ~/.sentropic/cv-muse-keyring \
  --account <account-id> --model muse-ember-1.0 --effort low \
  --keyring-key-env CV_MUSE_KEYRING_KEY
```

`list` must show exactly one `muse` account, status `active`, owner scope
`tenant-cv:transposition`.

## 2. Import (OVH kubeconfig for namespace `transpose-cv`)

```sh
set -euo pipefail
NS=transpose-cv
SRC=~/.sentropic/cv-muse-keyring
LIVE_SHA=$(kubectl -n $NS get deploy/transpose-cv-api \
  -o jsonpath='{.spec.template.spec.containers[0].image}' | sed 's/.*://')

kubectl -n $NS scale deploy/transpose-cv-api --replicas=0
kubectl -n $NS wait --for=delete pod -l app.kubernetes.io/component=api --timeout=180s

# Master key Secret, once (value read from .env, never echoed).
kubectl -n $NS get secret transpose-cv-seat-keyring-key >/dev/null 2>&1 \
  || kubectl -n $NS create secret generic transpose-cv-seat-keyring-key \
       --from-literal=SENTROPIC_LLM_MESH_KEYRING_KEY="$CV_MUSE_KEYRING_KEY"

# Ephemeral Secret from the keyring files (never `apply`).
kubectl -n $NS create secret generic transpose-cv-seat-keyring-import \
  $(find "$SRC" -maxdepth 1 -type f -printf '--from-file=%p ')

sed "s/REPLACE_WITH_LIVE_API_SHA/$LIVE_SHA/" k8s/operator/muse-seat-keyring-import-job.yaml \
  | kubectl create -f -
kubectl -n $NS wait --for=condition=complete job/transpose-cv-seat-keyring-import --timeout=180s \
  || kubectl -n $NS logs job/transpose-cv-seat-keyring-import
kubectl -n $NS logs job/transpose-cv-seat-keyring-import

# Always clean up, even after a failure.
kubectl -n $NS delete job/transpose-cv-seat-keyring-import --ignore-not-found
kubectl -n $NS delete secret/transpose-cv-seat-keyring-import --ignore-not-found
kubectl -n $NS scale deploy/transpose-cv-api --replicas=1
kubectl -n $NS rollout status deploy/transpose-cv-api --timeout=6m
```

## 3. Verify

`curl -s https://transpose-cv.sent-tech.ca/api/models` lists `muse`
(`muse-ember-1.0`). If it does not, read the api log line
`muse seat unavailable` (it carries only `errorName` / `errorCode`).

## Backup and loss

The PVC uses `block-standard` (reclaim `Retain`): deleting the claim keeps the
volume. That is not a backup. The keyring holds a live OAuth grant that the api
refreshes in place, so a copy goes stale; on loss, re-enroll offline (section 1)
and re-import (section 2).

The api image runs as uid 65532 and has no shell. The `seat-keyring-perms` init
container and the import Job therefore run `node` as root (`runAsUser: 0`), and
hand `/keyring` over to uid 65532: a fresh Cinder volume is root:root 0755, and
files written by earlier root images are root-owned. `fsGroup` is not used: it
does not change file owners and adds group permissions that llm-mesh rejects.

## Prerequisite (platform)

The `transpose-cv` ResourceQuota must allow one PVC
(`persistentvolumeclaims: "1"`, `requests.storage: 1Gi`) before this
manifest is deployed; otherwise the PVC is refused and the api pod stays
Pending.

## Rollback

Remove the three seat variables from `k8s/config.yaml` (muse disappears), or
delete the account files from the PVC. The API-key providers do not depend on
the keyring.
