import { HTTPAPIConfig } from './types'

// What an AI helper's answer (AI Generate, Ask AI to fix this) changes in the form: the request and the fields it
// maps. The rest is the person's and stays: "Only run if", retries, how many at once, Leave out empty values, and what
// the form has no field for (the timeout, and goneColumns, which keeps a deleted column's {{name}} from reading a
// saved key). The answer has none of these, only defaults for some (server lib/http-config-shape.ts toModalConfig).
export const requestPart = ({
  method, endpointUrl, queryParams, headers, body, responseMapping,
}: HTTPAPIConfig): Partial<HTTPAPIConfig> => ({ method, endpointUrl, queryParams, headers, body, responseMapping })
