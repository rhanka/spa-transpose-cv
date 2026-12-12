<script lang="ts">
  import { onMount } from 'svelte';

  const DISCLAIMER_VERSION = '2026-12-12-roles-training-fr';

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
  <div class="fixed inset-0 z-50 flex items-center justify-center" style="background: rgba(29, 17, 72, 0.85);">
    <div class="bg-white max-w-lg mx-4 p-8" style="box-shadow: var(--shadow-card);">
      <h2 class="text-xl font-semibold mb-4" style="font-family: 'Poppins', sans-serif; color: var(--color-purple-dark);">
        Conditions d’utilisation
      </h2>
      <div class="text-sm space-y-3 mb-6" style="color: var(--color-purple-light); line-height: 1.6;">
        <p>En utilisant ce service, vous reconnaissez les conditions suivantes :</p>
        <ul class="list-disc pl-5 space-y-1.5">
          <li>Les CV sont traités et hébergés temporairement sur l’infrastructure Kubernetes managée d’<strong>OVHcloud</strong>, au Canada.</li>
          <li>Les CV et documents générés sont chiffrés au repos avec <strong>AES-256-GCM</strong>, à l’aide d’une clé dérivée de votre mot de passe.</li>
          <li>L’analyse des CV est effectuée par le <strong>modèle d’IA que vous sélectionnez</strong>. Le CV lui est transmis par une connexion chiffrée (HTTPS). Lieu de traitement et usage pour l’entraînement, selon le fournisseur :
            <ul class="list-disc pl-5 mt-1 space-y-0.5">
              <li><strong>Mistral Small 4</strong> (Mistral AI) &mdash; Union européenne ; pas d’entraînement</li>
              <li><strong>GPT-6 Luna</strong> (OpenAI) &mdash; sans région garantie ; pas d’entraînement</li>
              <li><strong>Claude Sonnet 5.5</strong> (Anthropic) &mdash; sans région garantie ; pas d’entraînement</li>
              <li><strong>Command A Reasoning</strong> (Cohere) &mdash; Canada, États-Unis ou Royaume-Uni ; <strong>vos données peuvent servir à la recherche et à l’entraînement de Cohere</strong></li>
              <li><strong>Gemini 4 Hydrogen</strong> (Google) &mdash; sans région garantie ; pas d’entraînement</li>
              <li><strong>Muse Ember 1.0</strong> (Meta) &mdash; lieu non publié ; <strong>vos données peuvent servir à entraîner les modèles de Meta</strong></li>
            </ul>
          </li>
          <li>Chaque fournisseur peut conserver les échanges pour une durée limitée, notamment pour détecter les abus.</li>
          <li>Les CV et documents générés sont <strong>automatiquement supprimés après 48 heures</strong>.</li>
        </ul>
        <p class="text-xs mt-4" style="color: var(--color-purple-lighter);">
          Ce service est fourni par <strong>Sent-Tech</strong>, responsable du traitement des renseignements
          personnels qu’il implique. Finalité unique : transposer le CV déposé dans un modèle de document.
          Déposez uniquement un CV que la personne décrite vous a autorisé à transmettre.
          Questions et demandes d’accès, de rectification ou de suppression :
          <a href="mailto:admin@sent-tech.ca">admin@sent-tech.ca</a>.
        </p>
      </div>
      <button onclick={accept} class="w-full btn-primary">
        J’accepte ces conditions
      </button>
    </div>
  </div>
{/if}
