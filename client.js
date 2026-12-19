/* dsh-loopguard: settings page (browser half).
 *
 * A hand-written Module Loader bundle: no build step, React comes from the host's module table.
 * It adds one surface, the settings card on this plugin's page in Plugins
 * (slot plugins.bundle.config), and talks to the host half through /api/dsh-loopguard/settings
 * (see lib/settings.js). Texts follow the app language: Chinese for zh*, otherwise English.
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-agent-loop-guard',
  factory: (require) => {
    const React = require('react');
    const { createElement: h, useEffect, useState, useSyncExternalStore } = React;

    const PACKAGE_NAME = '@local/dsh-agent-loop-guard';
    const SETTINGS_PATH = '/api/dsh-loopguard/settings';

    const EN = {
      title: 'Settings',
      intro: 'The settings most people need. All others are in cordis.patch.yml.',
      fields: {
        enabled: ['Loop guard', 'Off: the guard does nothing at all.'],
        phraseCount: ['Hesitation limit ("let me" count)', 'When "let me" comes up this many times within 100 words of thinking, the response is stopped and the model thinks the step over. Lower is stricter.'],
        maxRethinks: ['Retries per step', 'A stopped response is tried again up to this many times in one step; after that the turn ends with an error. 0: no retry.'],
        recoverMaxTokens: ['Carry on a cut-off turn', 'When a response hits the output limit, add a step so the model carries on from where it stopped.'],
        loopStopAfterReminders: ['End a turn that ignores reminders', 'After this many ignored reminders the model gets a last warning; if nothing changes, the turn is ended. 0: remind only, never end the turn.'],
        maxStepsPerTurn: ['Step limit per turn', 'A turn is ended past this many steps. 0: no limit.'],
        dropReasoningOverChars: ['Drop thinking longer than (characters)', 'One block of thinking longer than this is removed from the context before the next step. 0: keep all thinking.'],
      },
      defaultIs: (value) => `Default: ${value}`,
      on: 'on',
      off: 'off',
      save: 'Save',
      saving: 'Saving…',
      restore: 'Restore defaults',
      loading: 'Loading…',
      saved: 'Saved. The guard was reloaded; new turns use the new values.',
      savedUnread: 'Saved, but the new values could not be read back. Reload the page to see them.',
      unchanged: 'Nothing to save.',
      restored: 'Defaults filled in. Press Save to apply them.',
      loadFailed: 'Could not read the settings. Is the plugin running?',
      notWritable: 'Settings cannot be changed here in this profile. Edit cordis.patch.yml instead.',
      saveFailed: (message) => `Could not save: ${message}`,
      range: (label, min, max) => `${label}: enter a whole number from ${min} to ${max}.`,
    };

    const ZH = {
      title: '设置',
      intro: '这里是最常用的几项。其余设置在 cordis.patch.yml 里。',
      fields: {
        enabled: ['启用循环护栏', '关闭后护栏完全不工作。'],
        phraseCount: ['犹豫打断阈值（let me 次数）', '思考里最近 100 个词出现这么多次 let me，就打断这次响应，让模型重想。数值越小越严格。'],
        maxRethinks: ['每步最多重想次数', '同一步里被打断的响应最多重试这么多次，仍然空转则回合以错误结束。0 表示不重试。'],
        recoverMaxTokens: ['接上被截断的回合', '响应撞到输出上限时追加一步，让模型从停下的地方接着做。'],
        loopStopAfterReminders: ['提醒被无视几次后结束回合', '同一条提醒被无视这么多次后发最后警告，仍然没有变化就结束回合。0 表示只提醒，不结束回合。'],
        maxStepsPerTurn: ['单回合步数上限', '超过这个步数就结束回合。0 表示不限制。'],
        dropReasoningOverChars: ['去掉超过这么多字符的思考', '超过这个长度的一段思考，会在下一步开始前从上下文里去掉。0 表示全部保留。'],
      },
      defaultIs: (value) => `默认：${value}`,
      on: '开',
      off: '关',
      save: '保存',
      saving: '正在保存…',
      restore: '恢复默认值',
      loading: '正在读取…',
      saved: '已保存。护栏已重新加载，新的回合按新值执行。',
      savedUnread: '已保存，但没能读回新值。刷新页面可以看到。',
      unchanged: '没有改动。',
      restored: '已填入默认值，点"保存"后生效。',
      loadFailed: '读取设置失败。插件在运行吗？',
      notWritable: '当前配置不允许在这里修改，请改 cordis.patch.yml。',
      saveFailed: (message) => `保存失败：${message}`,
      range: (label, min, max) => `${label}：请填 ${min} 到 ${max} 之间的整数。`,
    };

    const CSS = `
.dlg-card{display:flex;flex-direction:column;gap:14px;color:var(--dsw-alias-label-primary,inherit);font-size:13px;line-height:1.5}
.dlg-title{font-size:14px;font-weight:600;margin:0}
.dlg-intro{margin:0;color:var(--dsw-alias-label-secondary,#888)}
.dlg-rows{display:flex;flex-direction:column;border:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,.3));border-radius:8px;background:var(--dsw-alias-bg-layer-1,transparent)}
.dlg-row{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;padding:12px 14px;border-top:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,.3))}
.dlg-row:first-child{border-top:0}
.dlg-text{display:flex;flex-direction:column;gap:2px;min-width:0;flex:1 1 auto}
.dlg-label{font-weight:500}
.dlg-hint{color:var(--dsw-alias-label-secondary,#888);font-size:12px}
.dlg-default{color:var(--dsw-alias-label-tertiary,#999);font-size:12px}
.dlg-input{flex:0 0 auto;width:110px;padding:5px 8px;border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.5));border-radius:6px;background:var(--dsw-alias-bg-base,transparent);color:inherit;font:inherit;text-align:right}
.dlg-input:focus-visible,.dlg-switch:focus-visible,.dlg-button:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,#4c8dff);outline-offset:1px}
.dlg-input:disabled{opacity:.5}
.dlg-input[aria-invalid="true"]{border-color:var(--dsw-alias-state-error-primary,#d33)}
.dlg-switch{flex:0 0 auto;position:relative;width:36px;height:20px;border-radius:10px;border:0;padding:0;cursor:pointer;background:var(--dsw-alias-border-l2,rgba(128,128,128,.5));transition:background .12s}
.dlg-switch[aria-checked="true"]{background:var(--dsw-alias-button-primary-fill,#4c8dff)}
.dlg-switch::after{content:"";position:absolute;top:2px;left:2px;width:16px;height:16px;border-radius:50%;background:var(--dsw-alias-switch-thumb,#fff);transition:transform .12s}
.dlg-switch[aria-checked="true"]::after{transform:translateX(16px);background:var(--dsw-alias-bg-base,#fff)}
.dlg-switch:disabled{opacity:.5;cursor:default}
.dlg-actions{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.dlg-button{padding:6px 14px;border-radius:6px;border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.5));background:transparent;color:inherit;font:inherit;cursor:pointer}
.dlg-button:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.12))}
.dlg-button:disabled{opacity:.5;cursor:default}
.dlg-button.dlg-primary{background:var(--dsw-alias-button-primary-fill,#4c8dff);border-color:transparent;color:var(--dsw-alias-label-primary-inverted,#fff);font-weight:500}
.dlg-button.dlg-primary:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover,#3f7fee)}
.dlg-status{font-size:12px;color:var(--dsw-alias-label-secondary,#888)}
.dlg-status.dlg-error{color:var(--dsw-alias-state-error-primary,#d33)}
.dlg-status.dlg-ok{color:var(--dsw-alias-state-success-primary,#2a9d5c)}
@media (max-width:560px){.dlg-row{flex-direction:column}.dlg-input{width:100%;text-align:left}}
`;

    /** The text table for the app language: Chinese when the active locale id starts with "zh", otherwise English. */
    function dictionary(ctx) {
      let id = '';
      try {
        const snapshot = typeof ctx.locale?.getLocale === 'function' ? ctx.locale.getLocale() : undefined;
        id = typeof snapshot === 'string' ? snapshot : String(snapshot?.active ?? snapshot?.id ?? snapshot?.locale ?? '');
      } catch {
        id = '';
      }
      return id.toLowerCase().startsWith('zh') ? ZH : EN;
    }

    /** Re-render when the app language changes. */
    function useLocaleRevision(ctx) {
      const locale = ctx.locale;
      const can = typeof useSyncExternalStore === 'function' && typeof locale?.subscribe === 'function' && typeof locale?.getSnapshot === 'function';
      return useSyncExternalStore(
        can ? (notify) => locale.subscribe(notify) : () => () => undefined,
        can ? () => locale.getSnapshot() : () => null,
      );
    }

    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

    /** Read the settings; the route is briefly gone while the host reloads the plugin after a save. */
    async function fetchState(attempts) {
      let failure;
      for (let attempt = 0; attempt < attempts; attempt++) {
        try {
          const response = await fetch(`${SETTINGS_PATH}?_=${Date.now()}`, { cache: 'no-store' });
          if (response.ok) {
            const body = await response.json();
            if (body?.ok) return body;
          }
          failure = new Error(`status ${response.status}`);
        } catch (error) {
          failure = error;
        }
        await sleep(400);
      }
      throw failure;
    }

    const draftOf = (fields, values) => Object.fromEntries(fields.map((field) => [field.key, field.type === 'boolean' ? Boolean(values[field.key]) : String(values[field.key] ?? '')]));

    /**
     * What a save would send: the settings whose typed value differs from the running one.
     * Only changed settings are checked, so a value set outside the page's limits in the config file
     * does not block saving the others. `invalid` is the first changed setting that is not a whole
     * number within its limits.
     */
    function collectChanges(fields, current, draft) {
      const values = {};
      for (const field of fields) {
        const typed = draft[field.key];
        if (field.type === 'boolean') {
          if (typed !== current[field.key]) values[field.key] = typed;
          continue;
        }
        const text = String(typed).trim();
        if (text === String(current[field.key])) continue;
        const value = /^\d{1,9}$/.test(text) ? Number(text) : NaN;
        if (!Number.isInteger(value) || value < field.min || value > field.max) return { values: {}, invalid: field };
        if (value !== current[field.key]) values[field.key] = value;
      }
      return { values };
    }

    function SettingsCard({ ctx }) {
      useLocaleRevision(ctx);
      const t = dictionary(ctx);
      const [state, setState] = useState(null);
      const [draft, setDraft] = useState(null);
      const [status, setStatus] = useState({ kind: 'idle' });
      const [invalid, setInvalid] = useState('');

      const load = async (attempts) => {
        const next = await fetchState(attempts);
        setState(next);
        setDraft(draftOf(next.fields, next.values));
        return next;
      };

      useEffect(() => {
        let alive = true;
        fetchState(5).then(
          (next) => {
            if (!alive) return;
            setState(next);
            setDraft(draftOf(next.fields, next.values));
          },
          () => { if (alive) setStatus({ kind: 'load-failed' }); },
        );
        return () => { alive = false; };
      }, []);

      if (state === null || draft === null) {
        return h('div', { className: 'dlg-card' },
          h('p', { className: status.kind === 'load-failed' ? 'dlg-status dlg-error' : 'dlg-status', role: 'status' }, status.kind === 'load-failed' ? t.loadFailed : t.loading));
      }

      const busy = status.kind === 'saving';
      const locked = busy || !state.writable;
      const patch = (key, value) => {
        setDraft((current) => ({ ...current, [key]: value }));
        setInvalid('');
        setStatus({ kind: 'idle' });
      };

      const save = async () => {
        const { values, invalid: bad } = collectChanges(state.fields, state.values, draft);
        if (bad) {
          setInvalid(bad.key);
          setStatus({ kind: 'range', field: bad });
          return;
        }
        if (Object.keys(values).length === 0) {
          setStatus({ kind: 'unchanged' });
          return;
        }
        setStatus({ kind: 'saving' });
        try {
          const response = await fetch(SETTINGS_PATH, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ values }),
          });
          const body = await response.json().catch(() => ({}));
          if (!response.ok || !body?.ok) {
            if (body?.code === 'out-of-range' || body?.code === 'not-boolean') {
              const field = state.fields.find((candidate) => candidate.key === body.field);
              if (field) {
                setInvalid(field.key);
                setStatus({ kind: 'range', field });
                return;
              }
            }
            setStatus(body?.code === 'not-writable' ? { kind: 'not-writable' } : { kind: 'save-failed', message: String(body?.message ?? body?.code ?? response.status) });
            return;
          }
          await sleep(300);
          try {
            await load(10);
            setStatus({ kind: 'saved' });
          } catch {
            setStatus({ kind: 'saved-unread' });
          }
        } catch (error) {
          setStatus({ kind: 'save-failed', message: String(error?.message ?? error) });
        }
      };

      const restore = () => {
        setDraft(draftOf(state.fields, state.defaults));
        setInvalid('');
        setStatus({ kind: 'restored' });
      };

      const labelOf = (field) => (t.fields[field.key] ?? [field.key, ''])[0];
      const statusText = {
        idle: state.writable ? '' : t.notWritable,
        saving: t.saving,
        saved: t.saved,
        'saved-unread': t.savedUnread,
        unchanged: t.unchanged,
        restored: t.restored,
        'not-writable': t.notWritable,
        'load-failed': t.loadFailed,
      }[status.kind] ?? (status.kind === 'range' ? t.range(labelOf(status.field), status.field.min, status.field.max)
        : status.kind === 'save-failed' ? t.saveFailed(status.message) : '');
      const statusClass = status.kind === 'saved' || status.kind === 'saved-unread' ? 'dlg-status dlg-ok'
        : ['range', 'save-failed', 'not-writable', 'load-failed'].includes(status.kind) || (status.kind === 'idle' && !state.writable) ? 'dlg-status dlg-error'
        : 'dlg-status';

      const rows = state.fields.map((field) => {
        const [label, hint] = t.fields[field.key] ?? [field.key, ''];
        const id = `dlg-${field.key}`;
        const shownDefault = field.type === 'boolean' ? (state.defaults[field.key] ? t.on : t.off) : String(state.defaults[field.key]);
        const control = field.type === 'boolean'
          ? h('button', {
            type: 'button', id, className: 'dlg-switch', role: 'switch', disabled: locked,
            'aria-checked': draft[field.key] ? 'true' : 'false', 'aria-label': label, 'aria-describedby': `${id}-hint`,
            onClick: () => patch(field.key, !draft[field.key]),
          })
          : h('input', {
            id, className: 'dlg-input', type: 'text', inputMode: 'numeric', autoComplete: 'off', disabled: locked,
            value: draft[field.key], 'aria-invalid': invalid === field.key ? 'true' : 'false',
            'aria-label': label, 'aria-describedby': `${id}-hint`,
            onChange: (event) => patch(field.key, event.target.value),
          });
        return h('div', { className: 'dlg-row', key: field.key },
          h('div', { className: 'dlg-text' },
            h('span', { className: 'dlg-label', id: `${id}-label` }, label),
            h('span', { className: 'dlg-hint', id: `${id}-hint` }, hint),
            h('span', { className: 'dlg-default' }, t.defaultIs(shownDefault))),
          control);
      });

      return h('div', { className: 'dlg-card', 'data-plugin': 'dsh-loopguard' },
        h('h3', { className: 'dlg-title' }, t.title),
        h('p', { className: 'dlg-intro' }, t.intro),
        h('div', { className: 'dlg-rows' }, rows),
        h('div', { className: 'dlg-actions' },
          h('button', { type: 'button', className: 'dlg-button dlg-primary', disabled: locked, onClick: () => { void save(); } }, busy ? t.saving : t.save),
          h('button', { type: 'button', className: 'dlg-button', disabled: locked, onClick: restore }, t.restore),
          h('span', { className: statusClass, role: 'status' }, statusText)));
    }

    const plugin = {
      name: 'dsh-loopguard-settings',
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => {
          const style = document.createElement('style');
          style.dataset.plugin = 'dsh-loopguard';
          style.textContent = CSS;
          document.head.appendChild(style);
          return () => style.remove();
        }, 'dsh-loopguard: styles');

        ctx.slots.inject('plugins.bundle.config', () =>
          ctx.slots.register(
            { name: 'plugins.bundle.config', key: PACKAGE_NAME },
            () => h(SettingsCard, { ctx }),
          ),
        );
      },
    };

    /* For checks outside the app (test/unit-settings.mjs renders the card with a stand-in context). */
    plugin.SettingsCard = SettingsCard;
    plugin.collectChanges = collectChanges;
    plugin.texts = { en: EN, zh: ZH };
    return plugin;
  },
});
