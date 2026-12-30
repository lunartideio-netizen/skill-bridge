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

const mcpApp = new App({ name: 'Skill Bridge', version: '2.2.0' }, {});

class UiErrorBoundary extends React.Component<
  { children: React.ReactNode; onReset: () => void },
  { error: string | null }
> {
  constructor(props: { children: React.ReactNode; onReset: () => void }) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(err: unknown) {
    return { error: err instanceof Error ? err.message : String(err) };
  }

  override render() {
    if (this.state.error) {
      return (
        <div className="sb-shell" style={{ alignItems: 'center', justifyContent: 'center', padding: 20 }}>
          <div className="sb-card" style={{ maxWidth: 360 }}>
            <div className="sb-card-title">
              <span className="sb-badge danger">UI Error</span>
            </div>
            <div className="sb-mono">{this.state.error}</div>
            <div>
              <button
                className="sb-btn sm primary"
                onClick={() => {
                  this.setState({ error: null });
                  this.props.onReset();
                }}
              >
                Reload
              </button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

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

  const reloadHub = () => {
    void mcpApp
      .callServerTool({ name: 'open_skill_hub', arguments: { forceRefresh: true } })
      .then((res) => {
        if (res.structuredContent && 'skills' in res.structuredContent) {
          setHub(res.structuredContent as unknown as HubData);
        }
      })
      .catch(() => {});
  };

  return (
    <UiErrorBoundary onReset={reloadHub}>
      <SkillBridgeApp
        app={mcpApp}
        initialData={hub}
        hostLocale={hostLocale}
        hostTheme={hostTheme}
      />
    </UiErrorBoundary>
  );
}

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(<Bootstrap />);
}
