import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import { defineConfig, type Plugin } from 'vite';

const ROOT_DIR = import.meta.dirname;

/**
 * Rewrites barrel imports (`import { Shield, Activity } from 'lucide-react'`)
 * into direct per-icon module imports so Vite only transforms the ~70 icons
 * actually used instead of crawling all 1,650+ files in lucide-react on Windows.
 */
function lucideDirectImportsPlugin(): Plugin {
  const exportMap = new Map<string, string>();
  const entryPath = path.resolve(
    ROOT_DIR,
    'node_modules/lucide-react/dist/esm/lucide-react.js'
  );

  if (fs.existsSync(entryPath)) {
    const content = fs.readFileSync(entryPath, 'utf8');
    const re = /export\s*\{([^}]+)\}\s*from\s*['"]\.\/([^'"]+)['"]\s*;/g;
    let match: RegExpExecArray | null;
    while ((match = re.exec(content)) !== null) {
      const specifiers = match[1];
      const relTarget = match[2];
      const parts = specifiers.split(',');
      for (const rawPart of parts) {
        const m = /default\s+as\s+([A-Za-z0-9_$]+)/.exec(rawPart.trim());
        if (m) {
          exportMap.set(m[1], `lucide-react/dist/esm/${relTarget}`);
        }
      }
    }
  }

  return {
    name: 'lucide-direct-imports',
    apply: 'build',
    enforce: 'pre',
    transform(code, id) {
      if (exportMap.size === 0) return null;
      if (id.includes('node_modules') || !code.includes('lucide-react')) return null;

      let changed = false;
      const transformed = code.replace(
        /import\s*\{([^}]*)\}\s*from\s*['"]lucide-react['"]\s*;?/g,
        (fullMatch, specBlock: string) => {
          const directLines: string[] = [];
          const fallbackSpecs: string[] = [];

          for (const rawSpec of specBlock.split(',')) {
            const spec = rawSpec.trim();
            if (!spec) continue;
            if (spec.startsWith('type ')) {
              fallbackSpecs.push(spec);
              continue;
            }
            const aliasMatch = /^([A-Za-z0-9_$]+)(?:\s+as\s+([A-Za-z0-9_$]+))?$/.exec(spec);
            if (!aliasMatch) {
              fallbackSpecs.push(spec);
              continue;
            }
            const imported = aliasMatch[1];
            const local = aliasMatch[2] || imported;
            const target = exportMap.get(imported);
            if (target) {
              directLines.push(`import ${local} from '${target}';`);
              changed = true;
            } else {
              fallbackSpecs.push(spec);
            }
          }

          if (directLines.length === 0) return fullMatch;
          if (fallbackSpecs.length > 0) {
            directLines.push(`import { ${fallbackSpecs.join(', ')} } from 'lucide-react';`);
          }
          return directLines.join('\n');
        }
      );

      return changed ? { code: transformed, map: null } : null;
    },
  };
}

export default defineConfig(() => {
  return {
    base: process.env.ELECTRON_BUILD === 'true' ? './' : '/',
    plugins: [
      lucideDirectImportsPlugin(),
      react(),
      tailwindcss(),
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(ROOT_DIR, 'dist');
          const srcAssets = path.resolve(ROOT_DIR, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, { recursive: true, force: true });
          }
        },
      },
    ],
    resolve: {
      dedupe: ['react', 'react-dom'],
      alias: {
        '@': path.resolve(ROOT_DIR, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
