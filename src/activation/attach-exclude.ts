/**
 * The workspace walk every file source of Ask shares: the picker and the
 * mention list. Passing `undefined` instead would fall back to the user's
 * `files.exclude`, whose default covers only VCS metadata.
 */

export const ATTACH_FILE_EXCLUDE = "**/{node_modules,dist,out,build,.git,coverage}/**";
