#!/usr/bin/node
// `libreoffice` command for an image without a shell (upstream ships a shell script).
// oosplash is the native launcher that script ends up calling: it restarts soffice.bin
// on exit code 81, which every fresh profile triggers. It locates its files from argv[0],
// so argv[0] must be absolute. execve replaces this process: signals and timeouts sent by
// the caller reach oosplash directly.
const oosplash = '/usr/lib/libreoffice/program/oosplash';
process.execve(oosplash, [oosplash, ...process.argv.slice(2)], process.env);
