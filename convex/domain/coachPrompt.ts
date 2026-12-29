export const MAX_COACH_PROMPT_BYTES = 65_536;

const localDateToken = "{{localDate}}";
const isoWeekToken = "{{isoWeek}}";

export function decodeCoachPrompt(bytes: Uint8Array): string {
  if (bytes.byteLength > MAX_COACH_PROMPT_BYTES) {
    throw new Error("INVALID_COACH_PROMPT");
  }

  let template: string;
  try {
    // Keep the BOM visible so validation can reject it.
    template = new TextDecoder("utf-8", {
      fatal: true,
      ignoreBOM: true,
    }).decode(bytes);
  } catch {
    throw new Error("INVALID_COACH_PROMPT");
  }

  if (
    !template.includes(localDateToken) ||
    !template.includes(isoWeekToken) ||
    template.includes("\uFEFF") ||
    template.includes("\0") ||
    template.includes("{{{") ||
    template.includes("}}}") ||
    /\{\{|\}\}/.test(
      template.replaceAll(localDateToken, " ").replaceAll(isoWeekToken, " "),
    )
  ) {
    throw new Error("INVALID_COACH_PROMPT");
  }
  return template;
}

export function renderCoachPrompt(
  template: string,
  today: string,
  isoWeek: string,
): string {
  return template.replace(/\{\{(?:localDate|isoWeek)\}\}/g, (token) =>
    token === localDateToken ? today : isoWeek,
  );
}
