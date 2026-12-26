import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';
import { SkillBridgeApp } from './App.js';
import type { HubData } from './types.js';
import './styles.css';

const mcpApp = new App({ name: 'Skill Bridge', version: '2.1.0' }, {});

function Bootstrap() {
  const [hub, setHub] = useState<HubData | null>(null);
  const [hostLocale, setHostLocale] = useState<string | undefined>(undefined);
  const [hostTheme, setHostTheme] = useState<string | undefined>(undefined);

  useEffect(() => {
    let mounted = true;

    mcpApp.ontoolresult = (result) => {
      if (!mounted) return;
      const sc = result.structuredContent as unknown;
      if (sc && typeof sc === 'object' && 'skills' in sc) {
        setHub(sc as HubData);
      }
    };

    mcpApp.onhostcontextchanged = (ctx) => {
      if (!mounted) return;
      if (ctx.theme) {
        applyDocumentTheme(ctx.theme);
        setHostTheme(ctx.theme);
      }
      if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
      if (ctx.locale) setHostLocale(ctx.locale);
    };

    void (async () => {
      try {
        await mcpApp.connect();
        if (!mounted) return;
        const ctx = mcpApp.getHostContext();
        if (ctx?.theme) {
          applyDocumentTheme(ctx.theme);
          setHostTheme(ctx.theme);
        }
        if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
        if (ctx?.locale) setHostLocale(ctx.locale);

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
      initialData={hub}
      hostLocale={hostLocale}
      hostTheme={hostTheme}
    />
  );
}

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(<Bootstrap />);
}
