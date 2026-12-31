// Makes the smallest project each JavaScript framework needs to build the counter, installs it with
// npm, and prints how many packages that took and what they weigh on disk.
// `node scaffold.mjs <directory>`
import { execFileSync } from "node:child_process"
import { copyFileSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"

const root = process.argv[2]
const pins = JSON.parse(readFileSync("package.json", "utf8")).dependencies
const PROJECTS = {
  react: { file: "counter.jsx", deps: ["react", "react-dom", "@vitejs/plugin-react"], plugin: 'import p from "@vitejs/plugin-react"', main: 'import { hydrateRoot } from "react-dom/client"\nimport { Counter } from "./counter.jsx"\nhydrateRoot(document.getElementById("app"), <Counter />)' },
  vue: { file: "counter.vue", deps: ["vue", "@vitejs/plugin-vue"], plugin: 'import p from "@vitejs/plugin-vue"', main: 'import { createSSRApp } from "vue"\nimport Counter from "./counter.vue"\ncreateSSRApp(Counter).mount("#app")' },
  svelte: { file: "counter.svelte", deps: ["svelte", "@sveltejs/vite-plugin-svelte"], plugin: 'import { svelte as p } from "@sveltejs/vite-plugin-svelte"', main: 'import { hydrate } from "svelte"\nimport Counter from "./counter.svelte"\nhydrate(Counter, { target: document.getElementById("app") })' },
  "solid-2": { file: "counter.jsx", deps: ["solid-js", "@solidjs/web", "vite-plugin-solid"], plugin: 'import solid from "vite-plugin-solid"\nconst p = () => solid({ ssr: true })', main: 'import { hydrate } from "@solidjs/web"\nimport { Counter } from "./counter.jsx"\nhydrate(() => <Counter />, document.getElementById("app"))' },
  "solid-1": { file: "counter.jsx", deps: ["solid-js-1", "vite-plugin-solid-1"], plugin: 'import solid from "vite-plugin-solid"\nconst p = () => solid({ ssr: true })', main: 'import { hydrate } from "solid-js/web"\nimport { Counter } from "./counter.jsx"\nhydrate(() => <Counter />, document.getElementById("app"))' },
}

// `"solid-js-1": "npm:solid-js@1.9.21"` becomes `"solid-js": "1.9.21"`.
const real = (name) => (pins[name].startsWith("npm:") ? pins[name].slice(4).split(/@(?=[^@]*$)/) : [name, pins[name]])

function size(path) {
  const s = lstatSync(path)
  return s.isDirectory() ? readdirSync(path).reduce((n, f) => n + size(`${path}/${f}`), 0) : s.size
}

for (const [id, p] of Object.entries(PROJECTS)) {
  const dir = `${root}/${id}`
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
  const dependencies = Object.fromEntries([...p.deps, "vite"].map(real))
  writeFileSync(`${dir}/package.json`, JSON.stringify({ private: true, type: "module", dependencies }))
  writeFileSync(`${dir}/index.html`, '<!doctype html><title>Counter</title><div id="app"></div><script type="module" src="/main.jsx"></script>')
  writeFileSync(`${dir}/vite.config.js`, `${p.plugin}\nexport default { plugins: [p()], logLevel: "error" }\n`)
  writeFileSync(`${dir}/main.jsx`, p.main)
  copyFileSync(`${id}/${p.file}`, `${dir}/${p.file}`)
  execFileSync("npm", ["install", "--no-audit", "--no-fund", "--loglevel=error"], { cwd: dir, stdio: ["ignore", "ignore", "inherit"] })
  const packages = execFileSync("npm", ["ls", "--all", "--parseable"], { cwd: dir, encoding: "utf8" }).trim().split("\n").length - 1
  console.log([id, packages, size(`${dir}/node_modules`)].join("\t"))
}
