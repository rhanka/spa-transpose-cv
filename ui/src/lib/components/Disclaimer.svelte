<script lang="ts">
  import { onMount } from 'svelte';

  const DISCLAIMER_VERSION = '2026-12-17-short-sticky-fr';

  let show = $state(false);

  onMount(() => {
    if (localStorage.getItem('disclaimer_accepted') !== DISCLAIMER_VERSION) {
      show = true;
    }
  });

  function accept() {
    localStorage.setItem('disclaimer_accepted', DISCLAIMER_VERSION);
    show = false;
  }
</script>

{#if show}
  <!-- The panel never exceeds the viewport: the text scrolls, the button stays visible. -->
  <div class="fixed inset-0 z-50 flex items-center justify-center p-4" style="background: rgba(29, 17, 72, 0.85);">
    <div
      class="bg-white w-full max-w-lg flex flex-col"
      style="box-shadow: var(--shadow-card); max-height: calc(100dvh - 2rem);"
      role="dialog"
      aria-modal="true"
      aria-labelledby="disclaimer-title"
    >
      <h2
        id="disclaimer-title"
        class="shrink-0 text-xl font-semibold px-8 pt-8 pb-4"
        style="font-family: 'Poppins', sans-serif; color: var(--color-purple-dark);"
      >
        Conditions d’utilisation
      </h2>
      <div class="flex-1 min-h-0 overflow-y-auto px-8 text-sm space-y-3" style="color: var(--color-purple-light); line-height: 1.6;">
        <ul class="list-disc pl-5 space-y-1.5">
          <li>Vos CV sont hébergés au Canada (<strong>OVHcloud</strong>), chiffrés, et <strong>supprimés automatiquement après 48 heures</strong>.</li>
          <li>L’analyse est faite par le <strong>modèle d’IA que vous choisissez</strong>, via une connexion chiffrée.</li>
          <li><strong>Cohere et Meta (Muse) peuvent utiliser vos données pour entraîner leurs modèles.</strong> Les autres fournisseurs ne les utilisent pas pour l’entraînement.</li>
          <li>Déposez uniquement un CV que la personne décrite vous a autorisé à transmettre.</li>
        </ul>
        <details class="pb-1">
          <summary class="cursor-pointer font-medium" style="color: var(--color-purple-dark);">En savoir plus</summary>
          <div class="mt-2 space-y-2">
            <p>Lieu de traitement et usage pour l’entraînement, selon le fournisseur :</p>
            <ul class="list-disc pl-5 space-y-0.5">
              <li><strong>Mistral Small 4</strong> (Mistral AI) &mdash; Union européenne ; pas d’entraînement</li>
              <li><strong>GPT-6 Luna</strong> (OpenAI) &mdash; sans région garantie ; pas d’entraînement</li>
              <li><strong>Claude Sonnet 5.5</strong> (Anthropic) &mdash; sans région garantie ; pas d’entraînement</li>
              <li><strong>Command A Reasoning</strong> (Cohere) &mdash; Canada, États-Unis ou Royaume-Uni ; vos données peuvent servir à la recherche et à l’entraînement de Cohere</li>
              <li><strong>Gemini 4 Hydrogen</strong> (Google) &mdash; sans région garantie ; pas d’entraînement</li>
              <li><strong>Muse Ember 1.0</strong> (Meta) &mdash; lieu non publié ; vos données peuvent servir à entraîner les modèles de Meta</li>
            </ul>
            <p>Chaque fournisseur peut conserver les échanges pour une durée limitée, notamment pour détecter les abus.</p>
            <p>Hébergement sur l’infrastructure Kubernetes managée d’OVHcloud au Canada. Chiffrement au repos AES-256-GCM, avec une clé dérivée de votre mot de passe.</p>
            <p>
              <strong>Sent-Tech</strong> est responsable du traitement des renseignements personnels qu’il implique.
              Finalité unique : transposer le CV déposé dans un modèle de document.
            </p>
          </div>
        </details>
      </div>
      <div class="shrink-0 px-8 pt-4 pb-8 border-t" style="border-color: var(--color-purple-border, #E9E4F8);">
        <p class="text-xs mb-3" style="color: var(--color-purple-lighter);">
          Responsable : Sent-Tech. Questions et demandes d’accès, de rectification ou de suppression :
          <a href="mailto:admin@sent-tech.ca">admin@sent-tech.ca</a>.
        </p>
        <button onclick={accept} class="w-full btn-primary">
          J’accepte ces conditions
        </button>
      </div>
    </div>
  </div>
{/if}
