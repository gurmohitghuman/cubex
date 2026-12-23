import { HTTPAPIConfig } from './types'

// What an AI helper's answer (AI Generate, Ask AI to fix this) changes in the form: the request and the fields it
// maps. The rest is the person's and stays: "Only run if", retries, how many at once, Leave out empty values, and what
// the form has no field for (the timeout, and goneColumns, which keeps a deleted column's {{name}} from reading a
// saved key). The answer has none of these, only defaults for some (server lib/http-config-shape.ts toModalConfig).
export const requestPart = ({
  method, endpointUrl, queryParams, headers, body, responseMapping,
}: HTTPAPIConfig): Partial<HTTPAPIConfig> => ({ method, endpointUrl, queryParams, headers, body, responseMapping })

// The form with a template in it: the template's request and settings, but "Only run if" and the timeout stay when it
// has none of its own (without the rule a run would take every row), and so do the deleted columns the form's
// request read, next to the template's.
export const withTemplate = (form: HTTPAPIConfig, template: HTTPAPIConfig): HTTPAPIConfig => {
  const gone = [...new Set([...(form.goneColumns ?? []), ...(template.goneColumns ?? [])])]
  return {
    ...template, runIf: template.runIf || form.runIf, timeoutMs: template.timeoutMs ?? form.timeoutMs,
    goneColumns: gone.length ? gone : undefined,
  }
}
