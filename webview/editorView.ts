import { InputError, MULTIPLE, commonValues, fieldKeys, formatInput, isLob, parseInput } from '../src/data/editLogic';
import type { EditorInit, FromEditor, ToEditor } from '../src/data/messages';
import type { FieldInfo } from '../src/schema/types';
import { h } from './tableView';

export interface EditorHost {
  postMessage(msg: FromEditor): void;
}

/** Record editor form: one input per field (per element for extents), typed inputs, dirty tracking. */
export class EditorView {
  init?: EditorInit;
  /** keys changed by the user */
  readonly dirty = new Set<string>();
  private readonly inputs = new Map<string, HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>();
  private readonly fieldByKey = new Map<string, FieldInfo>();
  private errorEl!: HTMLElement;
  private triggers!: HTMLInputElement;
  private saveBtn!: HTMLButtonElement;

  constructor(
    private readonly root: HTMLElement,
    private readonly host: EditorHost,
  ) {
    root.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && (e.key === 's' || e.key === 'Enter')) {
        e.preventDefault();
        this.save();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        this.host.postMessage({ type: 'cancel' });
      }
    });
  }

  receive(msg: ToEditor): void {
    switch (msg.type) {
      case 'editorInit':
        this.init = msg;
        this.render();
        break;
      case 'error':
        this.errorEl.hidden = false;
        this.errorEl.textContent = msg.message;
        for (const [key, input] of this.inputs) input.classList.toggle('invalid', !!msg.field && this.fieldByKey.get(key)?.name === msg.field);
        break;
      case 'busy':
        this.root.classList.toggle('busy', msg.busy);
        if (this.saveBtn) this.saveBtn.disabled = msg.busy || !!this.init?.readOnly;
        break;
      case 'saved':
        break;
    }
  }

  private inputFor(f: FieldInfo, key: string, value: unknown): HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement {
    const ro = !!this.init?.readOnly || isLob(f.type);
    const multiple = value === MULTIPLE;
    const t = f.type.toLowerCase();
    let el: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
    if (t === 'logical') {
      el = h('select', {}, h('option', { value: '', text: multiple ? '‹multiple values›' : '' }), h('option', { value: 'yes', text: 'yes' }), h('option', { value: 'no', text: 'no' }), h('option', { value: '?', text: '?' }));
      el.value = multiple ? '' : value === true ? 'yes' : value === false ? 'no' : '?';
    } else if (t === 'date') {
      el = h('input', { type: 'date' });
      el.value = multiple || value === null ? '' : String(value);
    } else if (t === 'character' && /x\((\d+)\)/i.test(f.format) && Number(/x\((\d+)\)/i.exec(f.format)![1]) > 80) {
      el = h('textarea', { rows: 3 });
      el.value = multiple ? '' : formatInput(t, value);
    } else {
      el = h('input', { type: 'text', inputmode: ['integer', 'int64', 'decimal'].includes(t) ? 'decimal' : undefined });
      el.value = multiple ? '' : isLob(t) ? `<${t.toUpperCase()}>` : formatInput(t, value);
    }
    if (multiple && 'placeholder' in el) el.placeholder = '‹multiple values›';
    el.id = `f_${key}`;
    el.dataset.key = key;
    el.setAttribute('aria-label', key);
    if (ro) el.setAttribute('disabled', '');
    const mark = () => {
      this.dirty.add(key);
      el.classList.add('dirty');
      el.classList.remove('invalid');
    };
    el.addEventListener('input', mark);
    el.addEventListener('change', mark);
    return el;
  }

  render(): void {
    const init = this.init!;
    this.inputs.clear();
    this.dirty.clear();
    const common = commonValues(init.records, init.fields);
    const filter = h('input', {
      type: 'search',
      placeholder: 'Find field…',
      'aria-label': 'Find field',
      oninput: (e: Event) => {
        const q = (e.target as HTMLInputElement).value.toLowerCase();
        for (const row of this.root.querySelectorAll<HTMLElement>('.field-row')) row.hidden = !!q && !row.dataset.field!.toLowerCase().includes(q);
      },
    });
    this.triggers = h('input', { type: 'checkbox', id: 'disableTriggers', checked: init.disableTriggers });
    this.saveBtn = h('button', { className: 'primary', id: 'save', onclick: () => this.save(), disabled: init.readOnly }, init.mode === 'create' || init.mode === 'clone' ? 'Create' : 'Save');
    const toolbar = h(
      'div',
      { id: 'toolbar' },
      h('strong', { text: init.title }),
      filter,
      init.readOnly ? h('span', { className: 'badge', text: 'read-only' }) : h('label', { title: 'Disable CREATE / WRITE / ASSIGN / DELETE triggers for this save' }, this.triggers, ' disable triggers'),
      this.saveBtn,
      h('button', { onclick: () => this.copyJson(), title: 'Copy the record(s) as JSON' }, 'Copy JSON'),
      h('button', { onclick: () => this.host.postMessage({ type: 'cancel' }) }, init.readOnly ? 'Close' : 'Cancel'),
    );
    this.errorEl = h('div', { id: 'error', role: 'alert', hidden: true });
    const form = h('div', { id: 'form', role: 'form' });
    for (const f of init.fields) {
      const keys = fieldKeys(f);
      const inputs = keys.map((k) => {
        this.fieldByKey.set(k, f);
        const input = this.inputFor(f, k, common.get(k));
        this.inputs.set(k, input);
        if (isLob(f.type) && init.records.length === 1 && init.records[0].rowid) {
          return h('div', { className: 'lob' }, input, h('button', { 'data-lob': f.name, title: `Open the ${f.type.toUpperCase()} content`, onclick: () => this.host.postMessage({ type: 'openLob', field: f.name }) }, 'Open'));
        }
        return f.extent > 0 ? h('div', { className: 'extent' }, h('span', { className: 'ext', text: `[${k.slice(f.name.length + 1, -1)}]` }), input) : input;
      });
      form.append(
        h(
          'div',
          { className: 'field-row' + (f.mandatory ? ' mandatory' : ''), 'data-field': f.name },
          h('label', { for: `f_${keys[0]}`, title: [f.label, f.description, f.help].filter(Boolean).join('\n') }, f.name, f.mandatory ? ' *' : ''),
          h('div', { className: 'inputs' + (f.extent > 0 ? ' extents' : '') }, ...inputs),
          h('span', { className: 'hint', text: `${f.type}${f.extent ? `[${f.extent}]` : ''} ${f.format}` }),
        ),
      );
    }
    this.root.replaceChildren(toolbar, this.errorEl, form);
    this.root.classList.toggle('readonly', init.readOnly);
    (form.querySelector('input:not([disabled]),select:not([disabled]),textarea:not([disabled])') as HTMLElement | null)?.focus();
  }

  /** Typed values of the changed keys; throws InputError for invalid input */
  changes(): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    const keys = this.init!.mode === 'create' ? new Set([...this.dirty]) : this.dirty;
    for (const key of keys) {
      const f = this.fieldByKey.get(key)!;
      const input = this.inputs.get(key)!;
      out[key] = parseInput(f.type, input.value, key, f.mandatory && f.type.toLowerCase() !== 'character');
    }
    return out;
  }

  save(): void {
    if (this.init?.readOnly) return;
    try {
      const changes = this.changes();
      this.errorEl.hidden = true;
      this.host.postMessage({ type: 'save', changes, disableTriggers: this.triggers?.checked ?? false });
    } catch (e) {
      const key = e instanceof InputError ? e.key : '';
      this.errorEl.hidden = false;
      this.errorEl.textContent = (e as Error).message;
      const input = this.inputs.get(key);
      input?.classList.add('invalid');
      input?.focus();
    }
  }

  private copyJson(): void {
    const recs = this.init!.records.map((r) => r.values);
    this.host.postMessage({ type: 'copy', text: JSON.stringify(recs.length === 1 ? recs[0] : recs, null, 2) });
  }
}
