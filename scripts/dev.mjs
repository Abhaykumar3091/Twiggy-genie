import { spawn } from "node:child_process";

const children = [
  { name: "api", cmd: "npm", args: ["run", "dev", "--workspace=@twiggy/api"] },
  { name: "mcp", cmd: "npm", args: ["run", "dev", "--workspace=@twiggy/mcp"] },
  { name: "web", cmd: "npm", args: ["run", "dev", "--workspace=@twiggy/web"] },
];

const procs = children.map((c) => {
  const proc = spawn(c.cmd, c.args, { stdio: "inherit", shell: true });
  proc.on("exit", (code) => {
    console.log(`[${c.name}] exited with code ${code}`);
  });
  return proc;
});

for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => {
    for (const p of procs) p.kill();
    process.exit(0);
  });
}
