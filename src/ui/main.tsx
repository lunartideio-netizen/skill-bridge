import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';
import { SkillBridgeApp, type HubData } from './App.js';
import { detectLocale, type Locale } from './i18n.js';
import './styles.css';

const mcpApp = new App({ name: 'Skill Bridge', version: '1.0.0' }, {});

function Bootstrap() {
  const [hub, setHub] = useState<HubData | null>(null);
  const [locale, setLocale] = useState<Locale>(() => detectLocale());
  const [canMessage, setCanMessage] = useState(false);

  useEffect(() => {
    let mounted = true;

    // Register handlers BEFORE connect() so no host notification is missed
    mcpApp.ontoolresult = (result) => {
      if (!mounted) return;
      const sc = result.structuredContent as unknown;
      if (sc && typeof sc === 'object' && 'skills' in sc) {
        setHub(sc as HubData);
      }
    };

    mcpApp.onhostcontextchanged = (ctx) => {
      if (!mounted) return;
      if (ctx.theme) applyDocumentTheme(ctx.theme);
      if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
      if (ctx.locale) setLocale(detectLocale(ctx.locale));
    };

    void (async () => {
      try {
        await mcpApp.connect();
        if (!mounted) return;
        const ctx = mcpApp.getHostContext();
        if (ctx?.theme) applyDocumentTheme(ctx.theme);
        if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
        if (ctx?.locale) setLocale(detectLocale(ctx.locale));
        const caps = mcpApp.getHostCapabilities() as Record<string, unknown> | undefined;
        setCanMessage(Boolean(caps?.['message']));

        // If opened directly via entrypoint and toolresult hasn't populated yet, pull data
        setHub((cur) => {
          if (!cur) {
            void mcpApp
              .callServerTool({ name: 'open_skill_hub', arguments: {} })
              .then((res) => {
                if (mounted && res.structuredContent && 'skills' in res.structuredContent) {
                  setHub(res.structuredContent as unknown as HubData);
                }
              })
              .catch(() => {});
          }
          return cur;
        });
      } catch {
        // Standalone dev fallback
      }
    })();

    return () => {
      mounted = false;
    };
  }, []);

  return (
    <SkillBridgeApp
      app={mcpApp}
      hub={hub}
      onUpdateHub={setHub}
      locale={locale}
      onToggleLocale={() => setLocale((l) => (l === 'zh' ? 'en' : 'zh'))}
      canMessage={canMessage}
    />
  );
}

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(<Bootstrap />);
}
