/**
 * What every file under $MCPFS runs. It passes its arguments to the pi process that owns the servers and
 * prints the answer. Plain JavaScript, because Node does not run TypeScript from inside node_modules.
 */
import { connect } from "node:net";
import { text } from "node:stream/consumers";

const [socketPath = "", ...request] = process.argv.slice(2);
if (request.at(-1) === "-") request.splice(-1, 1, await text(process.stdin));

const socket = connect(socketPath);
socket.on("error", () => {
	console.error("These MCP servers are not available: the pi session that owns them has ended.");
	process.exit(1);
});
// Not end(): pi cancels the request when this connection closes, as it does when a timeout kills us.
socket.write(`${JSON.stringify(request)}\n`);

const answer = await text(socket);
if (!answer) {
	console.error("The pi session ended before it answered.");
	process.exit(1);
}
const { ok, output } = JSON.parse(answer);
(ok ? process.stdout : process.stderr).write(output.endsWith("\n") ? output : `${output}\n`);
process.exitCode = ok ? 0 : 1;
