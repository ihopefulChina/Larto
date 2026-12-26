/** A V8 substring can keep the entire input (including omitted URL parameters)
 * alive. Copy just the retained code units before a derived string enters a
 * long-lived diagnostic buffer. UTF-16 preserves unpaired surrogates too. */
export function copyDiagnosticText(text: string): string {
  return Buffer.from(text, 'utf16le').toString('utf16le')
}
