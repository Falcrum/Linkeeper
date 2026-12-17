// Podbija wersję (package.json + Cargo.toml), tworzy commit i tag, wypycha.
// Użycie: npm run release -- 0.2.0
import { execSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const v = process.argv[2];
if (!/^\d+\.\d+\.\d+$/.test(v ?? "")) {
  console.error("Podaj wersję, np.: npm run release -- 0.2.0");
  process.exit(1);
}
const sh = (c) => execSync(c, { stdio: "inherit" });
if (execSync("git status --porcelain").toString().trim()) {
  console.error("Najpierw zatwierdź lub odłóż zmiany (git status nie jest czysty).");
  process.exit(1);
}

const pkg = JSON.parse(readFileSync("package.json", "utf8"));
if (pkg.version === v) {
  console.error(`Wersja ${v} już jest ustawiona.`);
  process.exit(1);
}
pkg.version = v;
writeFileSync("package.json", JSON.stringify(pkg, null, 2) + "\n");

const cargo = "src-tauri/Cargo.toml";
writeFileSync(cargo, readFileSync(cargo, "utf8").replace(/^version = ".*"$/m, `version = "${v}"`));

sh("npm install --package-lock-only --ignore-scripts");
sh(`git add package.json package-lock.json ${cargo}`);
sh(`git commit -m "Release v${v}"`);
sh(`git tag -a v${v} -m "Linkeeper v${v}"`);
sh("git push origin HEAD --follow-tags");
console.log(`\nWypchnięto v${v}. Wydanie zbuduje się w GitHub Actions → Release.`);
