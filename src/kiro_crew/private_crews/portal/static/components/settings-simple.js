// <kc-settings-json>: the editor any settings section without a page of its
// own gets (the whole document as JSON, validated by the server).

import { h } from './base.js';
import { t } from '../strings.js';
import { SettingsSection, field } from './settings-common.js';

export class KcSettingsJson extends SettingsSection {
  heading() {
    const key = `settings.${this.sectionId}.title`;
    const title = t(key) === key ? this.sectionId : t(key);
    return { title, body: t('settings.json.body') };
  }

  form() {
    const area = h('textarea', {
      class: 'input',
      part: 'json',
      value: JSON.stringify(this.doc, null, 2),
      attrs: { rows: '16', spellcheck: 'false', 'aria-label': t('settings.json.label') },
    });
    this._area = area;
    return [h('div', { class: 'panel card' }, field(t('settings.json.label'), area, { hint: t('settings.json.hint') }))];
  }

  outgoing() {
    try {
      return JSON.parse(this._area ? this._area.value : '{}');
    } catch {
      return this.doc;
    }
  }

  async save(control) {
    try {
      JSON.parse(this._area.value);
    } catch {
      this.fail({ status: 400, message: t('settings.json.invalid') }, 'save');
      return;
    }
    return super.save(control);
  }
}
