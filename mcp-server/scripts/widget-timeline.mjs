// Run from mcp-server after npm run build. Only AWS credentials with read access to application logs are needed.
import { runInsightsQuery } from "../dist/src/server/reports_analytics.js";
import { timelineQuery, timelines } from "../dist/src/server/observation_timeline.js";
const hours = Number(process.argv[2] ?? 24);
if (!Number.isInteger(hours) || hours < 1 || hours > 744) throw new Error("Specify 1 to 744 hours");
const end = Math.floor(Date.now()/1000);
async function read(start, until) {
  const rows = await runInsightsQuery(timelineQuery, start * 1000, until * 1000);
  if (rows.length < 10000) return rows;
  if (until <= start) throw new Error("CloudWatch row limit reached in one second");
  const middle = Math.floor((start + until) / 2);
  return [...await read(start, middle), ...await read(middle + 1, until)];
}
const result = timelines(await read(end - hours * 3600, end));
console.error(result.length + " sessions with instrumented responses or widget observations in " + hours + " hours.");
for (const session of result) console.log(JSON.stringify(session));
