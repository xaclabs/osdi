import { defineConfig } from 'astro/config';
import tailwindcss from '@tailwindcss/vite';
import fumadocs from '@fumadocs/astro';

// Wrap every Markdown/MDX table in its own scroll container so wide reference
// tables scroll horizontally without splitting header and body layout boxes.
function wrapTables() {
  return {
    name: 'wrap-tables',
    element: {
      filter: ['table'],
      visit(node, ctx) {
        ctx.wrapNode(node, {
          type: 'element',
          tagName: 'div',
          properties: { className: ['neo-table-wrap'] },
          children: [],
        });
      },
    },
  };
}

export default defineConfig({
  site: 'https://osdi.xaclabs.dev',
  output: 'static',
  integrations: [fumadocs({ hastPlugins: [wrapTables] })],
  vite: {
    plugins: [tailwindcss()],
  },
});
