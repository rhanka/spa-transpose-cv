/**
 * Pure assembly of the QA conductor user message.
 *
 * Extracted from `conductorValidate()` in orchestrator.ts so the exact prompt
 * shape is unit-testable without pulling in the orchestrator's side effects.
 * Keep in sync with the mirror in core/spec/prompts/qa-conductor.md.
 */

export interface BuildQaUserPromptArgs {
  extraInstruction?: string;
  userRequest?: string;
  originalName: string;
  sourceText: string;
  outputText: string;
  structErrors: string[];
}

export function buildQaUserPrompt({
  extraInstruction,
  userRequest,
  originalName,
  sourceText,
  outputText,
  structErrors,
}: BuildQaUserPromptArgs): string {
  const trimmedRequest = userRequest?.trim();
  return `${extraInstruction ? extraInstruction + '\n\n' : ''}USER REQUEST: ${trimmedRequest ? trimmedRequest : '(none)'}\n\nSOURCE FILE: ${originalName}\n\nSOURCE TEXT:\n${sourceText}\n\n---\n\nGENERATED OUTPUT TEXT:\n${outputText}${structErrors.length > 0 ? `\n\nSTRUCTURAL VALIDATION ERRORS: ${structErrors.join('; ')}` : ''}`;
}
