<script lang="ts">
  let {
    label,
    checked,
    disabled = false,
    change,
  }: {
    label: string;
    checked: boolean;
    disabled?: boolean;
    change: (checked: boolean) => void;
  } = $props();
</script>

<label>
  <input
    type="checkbox"
    role="switch"
    {checked}
    {disabled}
    onchange={(event) => {
      const value = event.currentTarget.checked;
      event.currentTarget.checked = checked;
      change(value);
    }}
  />
  {label}
</label>

<style>
  label {
    display: flex;
    width: fit-content;
    align-items: center;
    gap: 8px;
  }

  input {
    appearance: none;
    display: grid;
    align-items: center;
    width: 36px;
    height: 22px;
    margin: 0;
    padding: 2px;
    border: 1px solid var(--border);
    border-radius: 12px;
    background: var(--surface-muted);
    cursor: pointer;
  }

  input::before {
    content: '';
    width: 16px;
    height: 16px;
    border-radius: 50%;
    background: var(--text-muted);
  }

  input:checked {
    background: var(--accent);
    border-color: var(--accent);
  }

  input:checked::before {
    justify-self: end;
    background: var(--accent-text);
  }

  input:disabled {
    cursor: default;
    opacity: 0.65;
  }
</style>
