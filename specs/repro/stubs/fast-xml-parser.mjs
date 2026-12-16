// Test stand-in for fast-xml-parser (node_modules is not installed).
// The repro tests feed JSON already shaped like the parser's output, so
// `parse` is JSON.parse. Everything the repo does with the result is real code.
export class XMLParser {
  parse(text) {
    return JSON.parse(text);
  }
}
