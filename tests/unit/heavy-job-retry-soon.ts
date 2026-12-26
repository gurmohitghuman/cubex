// Imported first by tests that wait for a job to try its busy sheet again: 200 ms instead of a server's 2 s. The
// setting is read when the server's modules load (lib/constants.ts). Not a test itself (no .test.ts).
process.env.HEAVY_JOB_RETRY_MS = '200'
