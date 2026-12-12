#!/usr/bin/env node
// Static site build. No dependencies: node build.mjs [--proof] [--serve]
// Reads site.config.json, content/*.mjs, data/*.json and templates/, writes dist/.
import { readFileSync, writeFileSync, mkdirSync, rmSync, readdirSync, copyFileSync, existsSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join, posix, extname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { estimateMetaFee } from "./src/fee-calc.mjs";

const ROOT = dirname(fileURLToPath(import.meta.url));
const DIST = join(ROOT, "dist");
const args = new Set(process.argv.slice(2));
const read = (p) => readFileSync(join(ROOT, p), "utf8");
const json = (p) => JSON.parse(read(p));

// ---------- config ----------
const config = json("site.config.json");
const productName = process.env.PRODUCT_NAME || config.productName;
const siteUrl = (process.env.SITE_URL || config.siteUrl).replace(/\/+$/, "");
const showProof = args.has("--proof") || process.env.SHOW_PROOF === "1" || config.showProof === true;
const rates = json("data/meta-rates.json");
const plansData = json("data/plans.json");

// ---------- tiny template engine ----------
// {{name}} escaped, {{{name}}} raw, {{#name}}..{{/name}} for lists, objects and truthy values,
// {{^name}}..{{/name}} for empty or falsy values, {{.}} for the current list item. {{PRODUCT}} is left for the last pass.
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
function lookup(ctx, key) {
  if (key === ".") return ctx["."];
  let v = ctx;
  for (const part of key.split(".")) { if (v == null) return undefined; v = v[part]; }
  return v;
}
const isEmpty = (v) => v == null || v === false || v === "" || (Array.isArray(v) && v.length === 0);
function render(tpl, ctx) {
  let out = tpl.replace(/\{\{([#^])([\w.]+)\}\}([\s\S]*?)\{\{\/\2\}\}/g, (_, kind, key, inner) => {
    const v = lookup(ctx, key);
    if (kind === "^") return isEmpty(v) ? render(inner, ctx) : "";
    if (isEmpty(v)) return "";
    if (Array.isArray(v)) return v.map((item, i) => render(inner, { ...ctx, ...(item && typeof item === "object" ? item : {}), ".": item, n: i + 1 })).join("");
    if (typeof v === "object") return render(inner, { ...ctx, ...v });
    return render(inner, ctx);
  });
  out = out.replace(/\{\{\{([\w.]+)\}\}\}/g, (_, key) => String(lookup(ctx, key) ?? ""));
  out = out.replace(/\{\{([\w.]+)\}\}/g, (m, key) => (key === "PRODUCT" ? m : esc(lookup(ctx, key) ?? "")));
  return out;
}

const templates = { layout: read("templates/layout.html") };
for (const f of readdirSync(join(ROOT, "templates/blocks"))) templates[f.replace(/\.html$/, "")] = read("templates/blocks/" + f);

// ---------- content ----------
const langs = [];
for (const f of readdirSync(join(ROOT, "content")).filter((f) => f.endsWith(".mjs")).sort((a, b) => (a === "en.mjs" ? -1 : b === "en.mjs" ? 1 : a.localeCompare(b)))) {
  langs.push((await import(pathToFileURL(join(ROOT, "content", f)).href)).default);
}
const defaultLang = langs.find((l) => l.lang === "en") || langs[0];
const allPages = langs.flatMap((l) => l.pages.map((p) => ({ ...p, site: l })));
const findPage = (id, lang) => allPages.find((p) => p.id === id && p.site.lang === lang) || allPages.find((p) => p.id === id && p.site === defaultLang);

const relHref = (fromPath, toPath) => {
  const rel = posix.relative("/" + fromPath, "/" + toPath);
  return rel === "" ? "./" : rel + "/";
};
const rootRel = (fromPath) => {
  const depth = fromPath.split("/").filter(Boolean).length;
  return depth === 0 ? "./" : "../".repeat(depth);
};
const absUrl = (path) => siteUrl + "/" + path;
const money = (n) => "$" + Math.round(n).toLocaleString("en-US");

// ---------- data handed to blocks ----------
function blockData(block, page) {
  const lang = page.site.lang;
  if (block.type === "plans") {
    return {
      plans: plansData.plans.map((p) => ({ ...p, ...(block.plans[p.id] || {}), repliesLabel: p.replies.toLocaleString("en-US") })),
      setupFrom: plansData.setup.usdFrom, setupTo: plansData.setup.usdTo,
      signupUrl: config.signupUrl || "", demoHref: "[[page:demo]]",
    };
  }
  if (block.type === "calculator") {
    const countries = rates.countries.map((c) => ({ code: c.code, name: c[lang] || c.en, sel: c.code === rates.defaultCountry ? " selected" : "" }));
    const example = (chatsPerDay) => rates.countries.map((c) => {
      const r = estimateMetaFee({ chatsPerDay, messagesPerChat: 5, ratePerMessageUsd: c.utility, freeAllowance: rates.freeAllowance, daysPerMonth: rates.daysPerMonth });
      return { name: c[lang] || c.en, messages: r.serviceMessages.toLocaleString("en-US"), fee: money(r.metaFeeUsd) };
    });
    const quiet = example(10), busy = example(30);
    return {
      countries,
      examples: quiet.map((q, i) => ({ name: q.name, quiet: q.fee, busy: busy[i].fee })),
      tableLabel: rates.tableLabel[lang] || rates.tableLabel.en,
      checkedLabel: rates.checkedLabel[lang] || rates.checkedLabel.en,
      allowance: rates.freeAllowance.toLocaleString("en-US"),
      planRows: plansData.plans.map((p) => ({ id: p.id, name: p.name, usd: p.usd })),
    };
  }
  if (block.type === "demo") return { widgetScriptUrl: config.widget.scriptUrl, widgetKey: config.widget.key, widgetLang: lang };
  return {};
}

function softwareJsonLd(page) {
  const data = {
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    name: productName,
    applicationCategory: "BusinessApplication",
    operatingSystem: "Web",
    url: absUrl(page.site.pages.find((p) => p.id === "home").path),
    inLanguage: page.site.lang,
    description: page.site.productDescription.replaceAll("{{PRODUCT}}", productName),
    publisher: { "@type": "Organization", name: config.companyName },
    offers: plansData.plans.map((p) => ({
      "@type": "Offer",
      name: p.name,
      price: p.usd.toFixed(2),
      priceCurrency: "USD",
      url: absUrl(findPage("pricing", page.site.lang).path),
      priceSpecification: { "@type": "UnitPriceSpecification", price: p.usd.toFixed(2), priceCurrency: "USD", billingDuration: "P1M", unitText: "month" },
    })),
  };
  return '<script type="application/ld+json">' + JSON.stringify(data).replace(/</g, "\\u003c") + "</script>";
}

// ---------- render pages ----------
rmSync(DIST, { recursive: true, force: true });
mkdirSync(join(DIST, "assets"), { recursive: true });
const warnings = [];
const built = [];

for (const page of allPages) {
  const site = page.site;
  const ui = site.ui;
  const blocks = page.blocks.filter((b) => b.type !== "proof" || showProof);
  const main = blocks.map((b) => {
    if (!templates[b.type]) throw new Error(`No template for block type "${b.type}" on page ${page.id}`);
    return render(templates[b.type], { ui, ...b, ...blockData(b, page) });
  }).join("\n");

  const versions = allPages.filter((p) => p.id === page.id);
  const alternates = versions.map((p) => ({ hreflang: p.site.lang, href: absUrl(p.path) }));
  const xDefault = versions.find((p) => p.site === defaultLang) || page;
  alternates.push({ hreflang: "x-default", href: absUrl(xDefault.path) });

  const nav = ui.nav.map((item) => {
    const target = findPage(item.page, site.lang);
    const foreign = target.site.lang !== site.lang;
    return { label: item.label, href: relHref(page.path, target.path), current: target === page ? ' aria-current="page"' : "", foreignAttrs: foreign ? ` hreflang="${target.site.lang}"` : "", foreignNote: foreign ? ui.foreignNote : "" };
  });
  const other = versions.find((p) => p.site !== site) || allPages.find((p) => p.id === "home" && p.site !== site);
  const langSwitch = other ? { href: relHref(page.path, other.path), label: other.site.ui.langName, lang: other.site.lang } : null;

  let html = render(templates.layout, {
    ui, lang: site.lang, dir: site.dir, title: page.title, description: page.description,
    canonical: absUrl(page.path), alternates, ogImage: siteUrl + "/assets/og.png", ogLocale: site.ogLocale,
    root: rootRel(page.path), homeHref: relHref(page.path, site.pages.find((p) => p.id === "home").path),
    nav, langSwitch, main,
    jsonld: page.jsonld ? softwareJsonLd(page) : "",
    scripts: (page.scripts || []).map((s) => ({ src: rootRel(page.path) + "assets/" + s })),
    reviewComment: site.reviewComment ? `<!-- ${site.reviewComment} -->` : "",
    year: new Date().getFullYear(), companyName: config.companyName,
  });

  html = html.replace(/\[\[page:([\w-]+)\]\]/g, (_, id) => {
    const target = findPage(id, site.lang);
    if (!target) throw new Error(`Unknown page "${id}" linked from ${page.id} (${site.lang})`);
    return relHref(page.path, target.path);
  });
  html = html.replaceAll("{{PRODUCT}}", esc(productName));
  const leftover = html.match(/\{\{[^}]*\}\}|\[\[page:[^\]]*\]\]/);
  if (leftover) throw new Error(`Unresolved placeholder ${leftover[0]} in ${site.lang}/${page.id}`);

  const outDir = join(DIST, page.path);
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, "index.html"), html);
  built.push(`${site.lang}  /${page.path}`);
}

// ---------- assets ----------
for (const f of readdirSync(join(ROOT, "assets"))) {
  const src = join(ROOT, "assets", f);
  if (extname(f) === ".svg") writeFileSync(join(DIST, "assets", f), readFileSync(src, "utf8").replaceAll("{{PRODUCT}}", esc(productName)));
  else copyFileSync(src, join(DIST, "assets", f));
}
const calcData = {
  rates: Object.fromEntries(rates.countries.map((c) => [c.code, c.utility])),
  freeAllowance: rates.freeAllowance, daysPerMonth: rates.daysPerMonth,
  plans: plansData.plans.map((p) => ({ id: p.id, name: p.name, usd: p.usd })),
};
writeFileSync(join(DIST, "assets", "calculator.js"),
  `"use strict";\n(function () {\n${read("src/fee-calc.mjs").replace(/^export /gm, "")}\nvar DATA = ${JSON.stringify(calcData)};\n${read("src/calculator-ui.js")}\n})();\n`);

const today = new Date().toISOString().slice(0, 10);
writeFileSync(join(DIST, "sitemap.xml"),
  `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
  allPages.map((p) => `  <url><loc>${esc(absUrl(p.path))}</loc><lastmod>${today}</lastmod></url>`).join("\n") + `\n</urlset>\n`);
writeFileSync(join(DIST, "robots.txt"), `User-agent: *\nAllow: /\nSitemap: ${siteUrl}/sitemap.xml\n`);

// ---------- report ----------
if (/^\[.*\]$/.test(productName)) warnings.push(`product name is still the placeholder "${productName}" (site.config.json or PRODUCT_NAME)`);
if (/example\.invalid/.test(siteUrl)) warnings.push("siteUrl is still https://example.invalid (canonical, hreflang, sitemap and Open Graph URLs are wrong until it is set)");
if (/YOUR-API-ORIGIN/.test(config.widget.scriptUrl)) warnings.push("demo page: widget script URL and key are placeholders, so the chat will not load");
if (!existsSync(join(ROOT, "assets", "og.png"))) warnings.push("assets/og.png is missing: add a 1200x630 PNG for link previews (og.svg is only a starting point)");
if (!config.signupUrl) warnings.push("signupUrl is empty: plan buttons point to the demo page instead of signup");
if (showProof) warnings.push("PROOF blocks are included: every one must hold real, permitted customer evidence before this build is published");
console.log(`Built ${built.length} pages into dist/ for "${productName}"${showProof ? " (with proof blocks)" : ""}:`);
for (const b of built) console.log("  " + b);
for (const w of warnings) console.log("  ! " + w);

// ---------- local preview ----------
if (args.has("--serve")) {
  const types = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".svg": "image/svg+xml", ".xml": "application/xml", ".txt": "text/plain; charset=utf-8", ".png": "image/png" };
  const port = Number(process.env.PORT || 4173);
  createServer((req, res) => {
    let p = posix.normalize(decodeURIComponent(new URL(req.url, "http://x").pathname));
    if (p.includes("..")) { res.writeHead(400).end(); return; }
    let file = join(DIST, p);
    if (existsSync(file) && statSync(file).isDirectory()) file = join(file, "index.html");
    if (!existsSync(file)) { res.writeHead(404, { "content-type": "text/plain" }).end("Not found"); return; }
    res.writeHead(200, { "content-type": types[extname(file)] || "application/octet-stream" }).end(readFileSync(file));
  }).listen(port, "127.0.0.1", () => console.log(`Preview: http://127.0.0.1:${port}/`));
}
