<script lang="ts">
  import { t } from '../i18n';
  import { displayModes, type DisplayMode } from '../messaging/protocol';

  let {
    mode,
    change,
    disabled = false,
  }: {
    mode: DisplayMode;
    change: (mode: DisplayMode) => void;
    disabled?: boolean;
  } = $props();
  const name = $props.id();
</script>

<fieldset {disabled}>
  <legend class="visually-hidden">{t('pageMode')}</legend>
  {#each displayModes as value (value)}
    <label>
      <input
        type="radio"
        {name}
        checked={mode === value}
        onchange={() => change(value)}
      />
      <span
        >{t(
          value === 'bilingual' ? 'pageModeBilingual' : 'pageModeReplace',
        )}</span
      >
    </label>
  {/each}
</fieldset>

<style>
  fieldset {
    display: flex;
    width: fit-content;
    padding: 2px;
    border: 1px solid var(--border);
    border-radius: 8px;
    margin: 0;
  }
  label {
    position: relative;
    cursor: pointer;
  }
  span {
    display: block;
    padding: 4px 8px;
    border-radius: 6px;
  }
  input {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    margin: 0;
    opacity: 0;
    cursor: inherit;
  }
  input:checked + span {
    background: var(--accent-soft);
  }
  input:focus-visible + span {
    outline: 2px solid var(--accent);
  }
  fieldset:disabled {
    opacity: 0.65;
  }
  .visually-hidden {
    position: absolute;
    width: 1px;
    height: 1px;
    clip-path: inset(50%);
    overflow: hidden;
  }
</style>
