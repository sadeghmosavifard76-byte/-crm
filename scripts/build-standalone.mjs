import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

const CSS_ORDER = [
  'tokens.css',
  'base.css',
  'layout.css',
  'components.css',
];

const JS_ORDER = [
  'config/app.config.example.js',
  'config/app.config.js',
  'src/app.js',
  'src/core/accountingEngine.js',
  'src/core/crmEngine.js',
  'src/core/jalali.js',
  'src/core/ordersEngine.js',
  'src/core/security.js',
  'src/core/store.js',
  'src/modules/accounting.js',
  'src/modules/accountingSubTabs.js',
  'src/modules/aiAssistant.js',
  'src/modules/analytics.js',
  'src/modules/bulkMessaging.js',
  'src/modules/crm.js',
  'src/modules/customerProfileModal.js',
  'src/modules/customers.js',
  'src/modules/orders.js',
  'src/modules/ordersDetailModal.js',
  'src/modules/ordersLinkModal.js',
  'src/modules/packing.js',
  'src/modules/parcels.js',
  'src/modules/supportChat.js',
  'src/modules/teamChat.js',
  'src/modules/today.js',
  'src/modules/tools.js',
  'src/services/aiAssistantService.js',
  'src/services/backendAdapter.js',
  'src/services/importExport.js',
  'src/services/messaging.js',
  'src/services/pdfReceiptService.js',
  'src/services/photoStore.js',
  'src/services/qrEncoder.js',
  'src/services/barcodeScanner.js',
  'src/services/xlsxService.js',
  'src/ui/feedback.js',
  'src/ui/jalaliPicker.js',
];

function resolveModuleId(fromRel, spec) {
  const fromDir = path.dirname(fromRel);
  const resolved = path.normalize(path.join(fromDir, spec)).replace(/\\/g, '/');
  return './' + resolved;
}

function transformEsmToCommonBundle(relPath, code) {
  let out = code;

  // 1. Handle re-exports: export { A, B as C } from './x.js';
  out = out.replace(
    /^export\s*\{([^}]+)\}\s*from\s*['"]([^'"]+)['"];?$/gm,
    (_, namesStr, spec) => {
      const targetId = resolveModuleId(relPath, spec);
      const assigns = namesStr
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .map((item) => {
          const parts = item.split(/\s+as\s+/);
          const orig = parts[0].trim();
          const exp = (parts[1] || parts[0]).trim();
          return `__exports.${exp} = __re.${orig};`;
        })
        .join(' ');
      return `{ const __re = __require("${targetId}"); ${assigns} }`;
    }
  );

  // 2. Handle imports: import { A, B as C } from './x.js';
  out = out.replace(
    /^import\s*\{([^}]+)\}\s*from\s*['"]([^'"]+)['"];?$/gm,
    (_, namesStr, spec) => {
      const targetId = resolveModuleId(relPath, spec);
      const destruct = namesStr
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .map((item) => {
          const parts = item.split(/\s+as\s+/);
          if (parts.length === 2) return `${parts[0].trim()}: ${parts[1].trim()}`;
          return parts[0].trim();
        })
        .join(', ');
      return `const { ${destruct} } = __require("${targetId}");`;
    }
  );

  // 3. Handle trailing export { ... };
  out = out.replace(
    /^export\s*\{([\s\S]*?)\};?\s*$/gm,
    (_, namesStr) => {
      const lines = namesStr
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .map((item) => {
          const parts = item.split(/\s+as\s+/);
          const local = parts[0].trim();
          const exp = (parts[1] || parts[0]).trim();
          return `__exports.${exp} = ${local};`;
        });
      return lines.join('\n');
    }
  );

  return out.trimEnd();
}

function buildStandalone() {
  const styleParts = CSS_ORDER.map((name) => {
    const css = fs.readFileSync(path.join(rootDir, 'src/styles', name), 'utf8').trimEnd();
    return `/* ===== ${name} ===== */\n${css}`;
  });
  const styleContent = styleParts.join('\n\n') + '\n';

  const moduleBlocks = JS_ORDER.map((relPath) => {
    const code = fs.readFileSync(path.join(rootDir, relPath), 'utf8');
    const transformed = transformEsmToCommonBundle(relPath, code);
    return `__define("./${relPath}", function(__require, __exports) {\n${transformed}\n});`;
  });

  const scriptContent = `(function() {
  'use strict';
  const __factories = Object.create(null);
  const __cache = Object.create(null);

  function __define(id, factory) {
    __factories[id] = factory;
  }

  function __require(id) {
    if (__cache[id]) return __cache[id];
    const factory = __factories[id];
    if (!factory) {
      throw new Error('Module not found in standalone bundle: ' + id);
    }
    const exportsObj = {};
    __cache[id] = exportsObj;
    factory(__require, exportsObj);
    return exportsObj;
  }

${moduleBlocks.join('\n\n')}

  __require('./src/app.js');
})();`;

  const styleHash = crypto.createHash('sha256').update(styleContent, 'utf8').digest('base64');
  const scriptHash = crypto.createHash('sha256').update(scriptContent, 'utf8').digest('base64');

  const bodyShell = fs.readFileSync(path.join(rootDir, 'src/shell.html'), 'utf8').trim();

  const html = `<!DOCTYPE html>
<html lang="fa" dir="rtl" data-theme="light">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
  <meta
    http-equiv="Content-Security-Policy"
    content="default-src 'self'; script-src 'sha256-${scriptHash}'; style-src 'sha256-${styleHash}'; img-src 'self' data: blob:; media-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' https: http://localhost:* http://127.0.0.1:*; object-src 'none'; base-uri 'self'; form-action 'self';"
  />
  <meta name="referrer" content="strict-origin-when-cross-origin" />
  <meta name="theme-color" content="#27180E" />
  <title>امپراطور چرم | سامانه استاندارد مدیریت و پیگیری سفارش‌ها</title>
  <style>${styleContent}</style>
</head>
<body>
  ${bodyShell}

  <script>${scriptContent}</script>
</body>
</html>
`;

  fs.writeFileSync(path.join(rootDir, 'emperor-leather-web.html'), html, 'utf8');
  fs.mkdirSync(path.join(rootDir, 'public'), { recursive: true });
  fs.writeFileSync(path.join(rootDir, 'public/emperor-leather-web.html'), html, 'utf8');

  console.log('Built emperor-leather-web.html (' + html.length + ' bytes)');
  console.log('style-src  sha256: sha256-' + styleHash);
  console.log('script-src sha256: sha256-' + scriptHash);
}

buildStandalone();
