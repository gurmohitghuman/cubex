// Imported first by tests of a column delete that answers before its cells are all in the trash: after 500 ms, not
// a server's 5 s. The setting is read when the server's modules load (lib/constants-trash.ts). Not a test itself (no
// .test.ts).
process.env.COLUMN_DELETE_WAIT_MS = '500'
