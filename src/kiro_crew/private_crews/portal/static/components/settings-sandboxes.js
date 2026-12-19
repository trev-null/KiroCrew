// <kc-settings-sandboxes>: the sandbox profiles a Crew can run on, and which one
// a new Crew takes. Each profile is edited in a dialog with the fields of its
// runner settings and its extra environment, whose values can be stored secrets.
// A profile on removed hosting (Kubernetes, E2B) is listed as retired, so it can
// be removed once its Crews have moved, and is never edited.

import { button, confirmDialog, h, iconButton, modal } from './base.js';
import { t } from '../strings.js';
import { icon } from '../icons.js';
import { emptyArt } from './ghost-art.js';
import { SettingsSection, envEditor, field, listInput, numberInput, textInput } from './settings-common.js';

const RETIRED = new Set(['kubernetes', 'e2b']);
const ID_RE = /^[a-z0-9][a-z0-9_-]{0,62}$/;

export class KcSettingsSandboxes extends SettingsSection {
  static section = 'sandboxes';
  static styles = `${SettingsSection.styles}
    .profiles { display: grid; gap: var(--_s3); }
    .profile { display: flex; align-items: center; gap: var(--_s4); padding: var(--_s4) var(--_s5); }
    .profile .icon-box { display: grid; place-items: center; width: 36px; height: 36px; border-radius: var(--_radius-sm); background: var(--_surface-2); border: 1px solid var(--_border); color: var(--_muted); flex: none; }
    .profile .what { flex: 1; min-width: 0; display: grid; gap: 2px; }
    .profile .what .row { display: flex; align-items: center; gap: var(--_s2); flex-wrap: wrap; }
  `;

  form() {
    const doc = this.doc;
    doc.profiles = Array.isArray(doc.profiles) ? doc.profiles : [];
    const list = h('div', { class: 'profiles', part: 'profiles' });
    if (!doc.profiles.length) {
      list.append(h('div', { class: 'panel empty' }, emptyArt(icon('terminal', { size: 24 }), 'pose-8'), h('h3', { text: t('settings.sandboxes.empty_title') }), h('p', { text: t('settings.sandboxes.empty_body') })));
    }
    for (const profile of doc.profiles) list.append(this.profileRow(profile));
    const defaultSelect = h(
      'select',
      {
        class: 'select',
        on: { change: (event) => { if (event.target.value) doc.default_profile = event.target.value; else delete doc.default_profile; } },
      },
      h('option', { value: '', text: t('settings.sandboxes.default_first') }),
      doc.profiles.filter((p) => !RETIRED.has(p.backend)).map((p) => h('option', { value: p.id, selected: doc.default_profile === p.id, text: p.name || p.id })),
    );
    return [
      h(
        'div',
        { class: 'panel card' },
        h('div', { class: 'switch-row' }, h('h3', { text: t('settings.sandboxes.profiles') }), button(t('settings.sandboxes.add'), { size: 'sm', iconName: 'plus', part: 'add-profile', onClick: () => this.edit(null) })),
        list,
      ),
      h('div', { class: 'panel card' }, field(t('settings.sandboxes.default'), defaultSelect, { hint: t('settings.sandboxes.default_hint') })),
    ];
  }

  profileRow(profile) {
    const name = profile.name || profile.id;
    const retired = RETIRED.has(profile.backend);
    const isolation = (profile.runner && profile.runner.isolation) || 'container';
    const detail = retired ? t('settings.sandboxes.retired_detail') : isolation === 'process' ? t('settings.sandboxes.isolation_process_short') : profile.image || '';
    return h(
      'div',
      { class: 'panel profile', part: 'profile' },
      h('span', { class: 'icon-box', attrs: { 'aria-hidden': 'true' } }, icon(retired ? 'alert' : 'server')),
      h(
        'div',
        { class: 'what' },
        h('div', { class: 'row' }, h('span', { class: 'cell-main', text: name }), retired ? h('span', { class: 'pill tone-warn', text: t('settings.sandboxes.retired') }) : null, !retired && this.doc.default_profile === profile.id ? h('span', { class: 'pill tone-accent', text: t('settings.sandboxes.is_default') }) : null),
        h('span', { class: 'cell-sub', text: [profile.id, detail].filter(Boolean).join(' · ') }),
      ),
      retired ? null : iconButton('pencil', t('settings.edit_named', { name }), { onClick: () => this.edit(profile) }),
      iconButton('trash', t('settings.remove_named', { name }), { onClick: () => this.remove(profile) }),
    );
  }

  async remove(profile) {
    const name = profile.name || profile.id;
    const sure = await confirmDialog(this.shadowRoot, { title: t('settings.sandboxes.remove_title', { name }), body: t('settings.sandboxes.remove_body'), confirmLabel: t('common.remove'), danger: true });
    if (!sure) return;
    this.doc.profiles = this.doc.profiles.filter((p) => p !== profile);
    if (this.doc.default_profile === profile.id) delete this.doc.default_profile;
    this.render();
  }

  edit(existing) {
    const draft = structuredClone(existing || { backend: 'runner' });
    draft.backend = 'runner';
    const body = h('div');
    const drawFields = () => {
      const settings = (draft.runner = draft.runner || {});
      const isolation = h(
        'select',
        { class: 'select', on: { change: (event) => { settings.isolation = event.target.value; drawFields(); } } },
        ['container', 'process'].map((value) => h('option', { value, selected: (settings.isolation || 'container') === value, text: t(`settings.sandboxes.isolation_${value}`) })),
      );
      const backendFields = [field(t('settings.sandboxes.isolation'), isolation), field(t('settings.sandboxes.labels'), listInput(settings, 'labels', { placeholder: 'gpu, eu-west', lower: true }), { hint: t('settings.sandboxes.labels_hint') })];
      const processIsolation = settings.isolation === 'process';
      if (processIsolation) delete draft.image;
      // h() drops the null image field and flattens backendFields; replaceChildren
      // would print both as text.
      body.replaceChildren(h('div', { class: 'stack' },
        h(
          'div',
          { class: 'grid2' },
          field(t('settings.field.id'), textInput(draft, 'id', { placeholder: 'standard', attrs: { autofocus: !existing, readonly: existing ? true : undefined } }), { hint: existing ? t('settings.id_fixed') : t('settings.id_hint') }),
          field(t('settings.field.name'), textInput(draft, 'name', { placeholder: t('settings.sandboxes.name_placeholder') })),
        ),
        processIsolation ? null : field(t('settings.sandboxes.image'), textInput(draft, 'image', { placeholder: 'ghcr.io/acme/kiro-crew:latest' }), { hint: t('settings.sandboxes.image_hint') }),
        h(
          'div',
          { class: 'grid2' },
          field(t('settings.sandboxes.cpu'), textInput(draft, 'cpu', { placeholder: '2' })),
          field(t('settings.sandboxes.memory'), textInput(draft, 'memory', { placeholder: '4Gi' })),
          field(t('settings.sandboxes.disk'), textInput(draft, 'disk', { placeholder: '20Gi' })),
          field(t('settings.sandboxes.idle'), numberInput(draft, 'idle_stop_minutes', { min: 0, max: 10080, placeholder: '120' }), { hint: t('settings.sandboxes.idle_hint') }),
        ),
        backendFields,
        h('div', { class: 'field' }, h('span', { class: 'label', text: t('settings.env') }), h('span', { class: 'hint', text: t('settings.env_hint') }), envEditor(draft, 'env', this.secrets)),
      ));
    };
    drawFields();
    const done = button(existing ? t('settings.apply') : t('settings.sandboxes.add'), { kind: 'primary', type: 'submit' });
    const cancel = button(t('common.cancel'));
    const handle = modal(this.shadowRoot, {
      title: existing ? t('settings.sandboxes.edit_title', { name: existing.name || existing.id }) : t('settings.sandboxes.add_title'),
      subtitle: t('settings.dialog_hint'),
      body: [body],
      footer: [cancel, done],
      wide: true,
      part: 'profile-dialog',
      onSubmit: () => {
        if (!ID_RE.test(draft.id || '')) {
          this.fail({ status: 400, message: t('settings.id_invalid') }, 'edit');
          return;
        }
        if (!existing && this.doc.profiles.some((p) => p.id === draft.id)) {
          this.fail({ status: 400, message: t('settings.id_taken') }, 'edit');
          return;
        }
        const index = this.doc.profiles.indexOf(existing);
        if (index >= 0) this.doc.profiles[index] = draft;
        else this.doc.profiles.push(draft);
        handle.close();
        this.render();
      },
    });
    cancel.addEventListener('click', () => handle.close());
  }
}
