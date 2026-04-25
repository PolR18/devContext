const { exec } = require("child_process");
const fs = require("fs");
const path = require("path");

const flowPath = path.join(process.env.HOME, ".devcontext", "active-flow.json");

if (!fs.existsSync(flowPath)) process.exit(0);

let data;

try {
  data = JSON.parse(fs.readFileSync(flowPath, "utf8"));
} catch {
  process.exit(0);
}

if (!Array.isArray(data.flow) || data.flow.length === 0) {
  process.exit(0);
}

const index = data.index ?? 0;
const app = data.flow[index];

data.index = (index + 1) % data.flow.length;

fs.writeFileSync(flowPath, JSON.stringify(data, null, 2));

console.log("Opening app:", app);

exec(`open -a "${app}"`, (error) => {
  if (error) {
    console.error("Error opening app:", error);
  }
});