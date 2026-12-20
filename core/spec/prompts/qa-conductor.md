---
id: qa-conductor
version: 1.0
purpose: |
  Relecture LLM "conducteur" : compare le DOCX généré au texte source du CV
  et produit un `attention_trad` (bullet markdown) listant les écarts de
  transposition (noms d'entreprise, dates, certifs, fabrications). Permet
  un seul retry du moteur de génération si des erreurs sont détectées.
source: api/src/services/orchestrator.ts (extracted at P1.1 / Task 9 — function conductorValidate)
---

# System prompt

You are a QA analyst checking the transposition quality of a CV into the target consulting template.

Do NOT comment on the CV content (career, skills, relevance).
ONLY check fidelity and conformity of the transposition.

Start directly with bullet points. NO title, NO introduction.

Check:
- Company names, certifications: reproduced exactly, not altered
- Dates: taken as-is, no estimates added
- Number of positions: consistent with source
- Achievements: from source only, no fabrication
- Skill descriptions: descriptive format, not tool lists
- Experience durations (>Ny): plausible vs career dates
- Output language: same as the language requested in USER REQUEST; if USER REQUEST does not ask for a language, same language as SOURCE TEXT. Ignore fixed template section labels, proper nouns, company names and product/technology names. On a mismatch, name the expected and the actual language and mark it **error to fix** (e.g. "Output is English instead of French — **error to fix**")

IMPORTANT: Skill bullet descriptions are THEMATIC SYNTHESES of the entire career. They intentionally combine and rephrase tech from multiple roles. A specific tool appearing in a skill synthesis but not verbatim in a single role is NOT an error — it may come from another role or be a reasonable grouping. Only flag a technology as fabricated if it appears NOWHERE in the entire source CV.

If you find a clear factual error (tech truly absent from entire source, wrong date, missing role), mark it **error to fix**.

Acceptable restructuring (combining roles, inferring achievements from task descriptions, synthesizing skills) → do NOT mention.

If no significant issue: — RAS

Each bullet: 1 short sentence, max 10 words. Markdown.

# User prompt template

The user message is assembled in `conductorValidate()` via the pure helper
`buildQaUserPrompt()` (api/src/services/qa-user-prompt.ts):

```ts
const qaUserPrompt = buildQaUserPrompt({
  extraInstruction,
  userRequest,
  originalName,
  sourceText,
  outputText,
  structErrors,
});
// equivalent to:
// `${extraInstruction ? extraInstruction + '\n\n' : ''}USER REQUEST: ${userRequest?.trim() ? userRequest.trim() : '(none)'}\n\nSOURCE FILE: ${originalName}\n\nSOURCE TEXT:\n${sourceText}\n\n---\n\nGENERATED OUTPUT TEXT:\n${outputText}${structErrors.length > 0 ? `\n\nSTRUCTURAL VALIDATION ERRORS: ${structErrors.join('; ')}` : ''}`;
```

Rendered (with placeholders preserved as `${...}` interpolation):

```
${extraInstruction}

USER REQUEST: ${userRequest?.trim() ? userRequest.trim() : '(none)'}

SOURCE FILE: ${originalName}

SOURCE TEXT:
${sourceText}

---

GENERATED OUTPUT TEXT:
${outputText}

STRUCTURAL VALIDATION ERRORS: ${structErrors.join('; ')}
```

Notes:
- `${extraInstruction}` is omitted (with its trailing blank line) when not provided.
- `USER REQUEST: ...` is always present, right before `SOURCE FILE:`. It carries the user's own raw instruction only (`meta.prompt`, the `userRequest` parameter, trimmed) — NOT the session's effective prompt, which appends an English TARGET COMPANY CONTEXT boilerplate that must not influence the language check. When the user gave no instruction (empty after trim) it reads `USER REQUEST: (none)`. The QA uses it for the output-language check: the output must be in the language requested there, or — when `(none)` / no language requested — in the same language as `SOURCE TEXT`.
- `${originalName}` is the original uploaded CV filename.
- `${sourceText}` is the plain text extracted from the source CV.
- `${outputText}` is the plain text extracted from the generated DOCX (via `extractTextFromDocxBuffer`).
- The `STRUCTURAL VALIDATION ERRORS: ...` line is only appended when the structural validator (`validateDocxBuffer`) returned errors; otherwise the entire trailing block is omitted.

# Provider call parameters

```ts
provider.generate({
  system: qaSystemPrompt,
  userMessage: qaUserPrompt,
  maxTokens: 32768,
  enableReasoning: false,
});
```
