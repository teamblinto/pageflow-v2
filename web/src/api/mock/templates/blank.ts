import type { TemplateFiles } from '@pageflow/shared'

/** Starting point for a new template: small, valid, and shows each marker once. */
export const blankTemplate: TemplateFiles = {
  'index.html': `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title data-pf-text="meta.title" data-pf-max="70">Page title</title>
  <meta name="description" data-pf-content="meta.description" data-pf-max="160" content="One sentence for search results.">
  <meta data-pf-var="--brand" data-pf-label="Brand colour" data-pf-type="color" data-pf-options="#1d4ed8|#166534|#9a3412" content="#1d4ed8">
  <link rel="stylesheet" href="styles.css">
</head>
<body>
  <main>
    <section data-pf-section="hero">
      <h1 data-pf-text="hero.title" data-pf-max="80">Say what you offer</h1>
      <p data-pf-text="hero.text" data-pf-max="240">Explain it in one or two sentences.</p>
      <a class="button" href="#" data-pf-link="hero.cta.link" data-pf-text="hero.cta.label" data-pf-max="28" data-pf-label="Main button">Get in touch</a>
    </section>
    <section data-pf-section="features">
      <h2 data-pf-text="features.title" data-pf-max="60">Why choose us</h2>
      <ul data-pf-list="features.items" data-pf-min="3" data-pf-max-items="6">
        <li><h3 data-pf-text="name" data-pf-max="48">First reason</h3><p data-pf-text="body" data-pf-max="180">A short explanation.</p></li>
        <li><h3 data-pf-text="name" data-pf-max="48">Second reason</h3><p data-pf-text="body" data-pf-max="180">A short explanation.</p></li>
        <li><h3 data-pf-text="name" data-pf-max="48">Third reason</h3><p data-pf-text="body" data-pf-max="180">A short explanation.</p></li>
      </ul>
    </section>
  </main>
  <script src="script.js"></script>
</body>
</html>
`,
  'styles.css': `:root { --brand: #1d4ed8; }
* { box-sizing: border-box; margin: 0; }
body { font: 1.0625rem/1.6 system-ui, sans-serif; color: #16181d; }
main { width: min(100% - 2.5rem, 60rem); margin-inline: auto; padding-block: 5rem; display: grid; gap: 5rem; }
h1 { font-size: clamp(2.25rem, 6vw, 4rem); line-height: 1.05; text-wrap: balance; }
h1 + p { margin-top: 1.25rem; max-width: 36rem; font-size: 1.25rem; }
.button { display: inline-block; margin-top: 1.5rem; padding: .875rem 1.5rem; background: var(--brand); color: #fff; text-decoration: none; }
ul { list-style: none; padding: 0; margin-top: 2rem; display: grid; grid-template-columns: repeat(auto-fit, minmax(14rem, 1fr)); gap: 2rem; }
`,
  'script.js': `// Optional. Runs once the page has loaded. Network requests are blocked.
`,
}
