<script lang="ts">
  import { createEventDispatcher } from 'svelte';
  import Icon from './Icon.svelte';
  import DialogFrame from './DialogFrame.svelte';

  export let open = false;

  const dispatch = createEventDispatcher();

  // Form state
  let nodeName = '';
  let modulePath = '';
  let baseClassSelection = 'cascade.Node';
  let customBaseClass = '';
  let autoModulePath = true;

  // Available base classes with their descriptions and code templates
  const baseClasses = [
    {
      id: 'cascade.Node',
      label: 'Node',
      description: 'Base class for all nodes - use for general purpose computation',
      template: 'node'
    },
    {
      id: 'cascade.image',
      label: 'Image',
      description: 'Image processing template: an image input drawn to a canvas output',
      template: 'image'
    },
    {
      id: 'custom',
      label: 'Other',
      description: 'Specify a custom base class path',
      template: 'node'
    }
  ];

  // Get the actual base class value
  $: baseClass = baseClassSelection === 'custom' ? customBaseClass : baseClassSelection;

  // Auto-generate module path from name
  $: if (autoModulePath && nodeName) {
    // Convert name to lowercase, replace spaces with nothing, use as module name
    const safeName = nodeName.toLowerCase().replace(/[^a-z0-9]/g, '');
    modulePath = `local.${safeName}`;
  }

  function handleModulePathInput() {
    // User manually edited, disable auto-generation
    autoModulePath = false;
  }

  function handleNameInput() {
    // Re-enable auto if module path matches expected auto value
    const safeName = nodeName.toLowerCase().replace(/[^a-z0-9]/g, '');
    const expectedPath = `local.${safeName}`;
    if (modulePath === expectedPath || modulePath === '') {
      autoModulePath = true;
    }
  }

  function handleSubmit() {
    if (!nodeName.trim()) return;
    if (baseClassSelection === 'custom' && !customBaseClass.trim()) return;

    const selectedBase = baseClasses.find(b => b.id === baseClassSelection);

    dispatch('create', {
      name: nodeName.trim(),
      modulePath: modulePath || `local.${nodeName.toLowerCase().replace(/[^a-z0-9]/g, '')}`,
      baseClass,
      template: selectedBase?.template || 'node'
    });

    // Reset form
    resetForm();
  }

  function handleCancel() {
    resetForm();
    dispatch('close');
  }

  function resetForm() {
    nodeName = '';
    modulePath = '';
    baseClassSelection = 'cascade.Node';
    customBaseClass = '';
    autoModulePath = true;
    open = false;
  }

  function handleKeydown(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      handleCancel();
    } else if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSubmit();
    }
  }

  // Focus name input when dialog opens
  let nameInput: HTMLInputElement;
  $: if (open && nameInput) {
    setTimeout(() => nameInput?.focus(), 50);
  }
</script>

<svelte:window on:keydown={handleKeydown} />

{#if open}
  <DialogFrame title="Create Custom Node" titleId="custom-node-title" width={380} maxHeight="90vh" animated on:close={handleCancel}>
      <form on:submit|preventDefault={handleSubmit}>
        <div class="form-group">
          <label for="node-name">Node Name</label>
          <input
            id="node-name"
            type="text"
            bind:value={nodeName}
            bind:this={nameInput}
            on:input={handleNameInput}
            placeholder="e.g., ParticleField"
            autocomplete="off"
          />
          <span class="hint">The display name for your node</span>
        </div>

        <div class="form-group">
          <label for="module-path">Module Path</label>
          <input
            id="module-path"
            type="text"
            bind:value={modulePath}
            on:input={handleModulePathInput}
            placeholder="e.g., project.particle-field"
            autocomplete="off"
          />
          <span class="hint">
            Unique identifier for the node module
            {#if autoModulePath}
              <span class="auto-badge">auto</span>
            {/if}
          </span>
        </div>

        <div class="form-group">
          <span class="field-label">Base Class</span>
          <div class="base-class-options">
            {#each baseClasses as base}
              <label class="radio-option" class:selected={baseClassSelection === base.id}>
                <input
                  type="radio"
                  name="baseClass"
                  value={base.id}
                  bind:group={baseClassSelection}
                />
                <div class="radio-content">
                  <div class="radio-header">
                    <span class="radio-label">{base.label}</span>
                    {#if base.id !== 'custom'}
                      <span class="radio-path">{base.id}</span>
                    {/if}
                  </div>
                  {#if base.id === 'custom' && baseClassSelection === 'custom'}
                    <input
                      type="text"
                      class="custom-base-input"
                      bind:value={customBaseClass}
                      placeholder="e.g., cascade.mylib.MyBaseNode"
                      autocomplete="off"
                      on:click|stopPropagation
                    />
                  {/if}
                </div>
              </label>
            {/each}
          </div>
        </div>

        <div class="dialog-footer">
          <button type="button" class="cancel-button" on:click={handleCancel}>
            Cancel
          </button>
          <button type="submit" class="create-button" disabled={!nodeName.trim() || (baseClassSelection === 'custom' && !customBaseClass.trim())}>
            <Icon name="Zap" size={14} />
            Create Node
          </button>
        </div>
      </form>
  </DialogFrame>
{/if}

<style>
  form {
    padding: 16px;
    display: flex;
    flex-direction: column;
    gap: 14px;
  }

  .form-group {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .form-group > label,
  .field-label {
    font-size: 12px;
    font-weight: 500;
    color: var(--text-muted);
  }

  .form-group input[type="text"] {
    padding: 8px 10px;
    background: var(--surface-panel-alt);
    border: 1px solid var(--border-divider);
    border-radius: 4px;
    color: var(--text-bright);
    font-size: 13px;
    font-family: 'SF Mono', Monaco, monospace;
    transition: border-color 0.15s;
  }

  .form-group input[type="text"]:focus {
    outline: none;
    border-color: var(--accent-alt);
  }

  .form-group input[type="text"]::placeholder {
    color: var(--text-faintest);
  }

  .hint {
    font-size: 11px;
    color: var(--text-subtle);
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .auto-badge {
    padding: 1px 6px;
    background: var(--accent-alt-tint);
    color: var(--accent-alt);
    border-radius: 10px;
    font-size: 10px;
    text-transform: uppercase;
    font-weight: 500;
  }

  .base-class-options {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .radio-option {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 8px 10px;
    background: var(--surface-panel-alt);
    border: 1px solid var(--border-divider);
    border-radius: 4px;
    cursor: pointer;
    transition: all 0.15s;
  }

  .radio-option:hover {
    border-color: var(--border-strong);
    background: var(--surface-control);
  }

  .radio-option.selected {
    border-color: var(--accent-alt);
    background: var(--accent-alt-tint-weak);
  }

  .radio-option input[type="radio"] {
    margin: 0;
    accent-color: var(--accent-alt);
    flex-shrink: 0;
  }

  .radio-content {
    display: flex;
    flex-direction: column;
    gap: 0;
    flex: 1;
    min-width: 0;
  }

  .radio-header {
    display: flex;
    align-items: baseline;
    gap: 8px;
  }

  .radio-label {
    font-size: 13px;
    font-weight: 500;
    color: var(--text-bright);
  }

  .radio-path {
    font-size: 10px;
    font-family: 'SF Mono', Monaco, monospace;
    color: var(--text-faintest);
  }

  .custom-base-input {
    margin-top: 8px;
    padding: 8px 10px;
    background: var(--surface-control);
    border: 1px solid var(--border-strong);
    border-radius: 4px;
    color: var(--text-bright);
    font-size: 13px;
    font-family: 'SF Mono', Monaco, monospace;
    width: 100%;
    box-sizing: border-box;
  }

  .custom-base-input:focus {
    outline: none;
    border-color: var(--accent-alt);
    background: var(--surface-panel-alt);
  }

  .custom-base-input::placeholder {
    color: var(--text-faintest);
  }

  .dialog-footer {
    display: flex;
    justify-content: flex-end;
    gap: 12px;
    padding-top: 12px;
    border-top: 1px solid var(--border-divider);
    margin-top: 8px;
  }

  .cancel-button,
  .create-button {
    padding: 8px 16px;
    border-radius: 4px;
    font-size: 13px;
    font-weight: 500;
    cursor: pointer;
    transition: all 0.15s;
  }

  .cancel-button {
    background: transparent;
    border: 1px solid var(--border-divider);
    color: var(--text-secondary);
  }

  .cancel-button:hover {
    background: var(--tint-weak);
    border-color: var(--border-strong);
    color: var(--text-bright);
  }

  .create-button {
    display: flex;
    align-items: center;
    gap: 6px;
    background: var(--accent-alt);
    border: none;
    color: var(--text-on-accent);
  }

  .create-button:hover:not(:disabled) {
    background: var(--accent-alt-hover);
  }

  .create-button:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }
</style>
