// The production main process imports hashed chunks. Also notice an accidental
// return to resolving the external SDK from individual files inside app.asar.
export function mcpImport(name) {
  if (name.startsWith('@modelcontextprotocol/sdk/')) return 'external'
  return /(?:^|\/)(mcp|inMemory|streamableHttp)-[\w-]+\.js$/.exec(name)?.[1]
}
