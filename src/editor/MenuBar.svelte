<script lang="ts">
  import { createEventDispatcher } from 'svelte';
  import { editorMenu, modeSwitchAction } from './editorChrome';

  const MODES = [['studio', 'Studio'], ['editor', 'Editor']] as const;

  export let documentName: string = 'Untitled';
  export let canUndo: boolean = false;
  export let canRedo: boolean = false;
  /** In Editor mode the View menu offers the way back to Studio. */
  export let editorMode: boolean = false;
  /** False in a frozen export: there is no Studio to open, so the switch and Reset Layout are not offered. */
  export let studioReachable: boolean = true;
  /** A Studio opened from an exported editor can hand the session back to it. */
  export let backToEditor = false;
  /** A frozen export has no server to open from, save to or rename on. */
  export let frozen = false;
  /** The graph has presets, so Editor mode's View menu offers the way back to the Gallery. */
  export let galleryReachable = false;

  const dispatch = createEventDispatcher();

  let activeMenu: string | null = null;
  let editingName = false;
  let nameInput: HTMLInputElement;
  let editedName = documentName;
  let createButtonElement: HTMLButtonElement;

  $: editedName = documentName;

  function handleMenuClick(menu: string) {
    if (activeMenu === menu) {
      activeMenu = null;
    } else {
      activeMenu = menu;
    }
  }

  function handleMenuItemClick(action: string) {
    dispatch('action', action);
    activeMenu = null;
  }

  function handleCreateClick() {
    // Get position of Create button to position NodePanel below it
    if (createButtonElement) {
      const rect = createButtonElement.getBoundingClientRect();
      dispatch('openNodePanel', { x: rect.left, y: rect.bottom + 4 });
    } else {
      dispatch('action', 'addNode');
    }
    activeMenu = null;
  }

  function handleClickOutside(e: MouseEvent) {
    const target = e.target as HTMLElement;
    if (!target.closest('.menu-bar')) {
      activeMenu = null;
    }
  }

  function startEditingName() {
    editingName = true;
    editedName = documentName;
    setTimeout(() => {
      nameInput?.focus();
      nameInput?.select();
    }, 0);
  }

  function finishEditingName() {
    editingName = false;
    if (editedName.trim() && editedName !== documentName) {
      dispatch('nameChange', editedName.trim());
    }
  }

  function handleNameKeydown(e: KeyboardEvent) {
    if (e.key === 'Enter') {
      finishEditingName();
    } else if (e.key === 'Escape') {
      editingName = false;
      editedName = documentName;
    }
  }

  // File shortcuts use Alt to avoid conflicting with browser shortcuts.
  const fileModKey = '⌥';

  $: forMode = <T extends { type?: string; action?: string }>(items: T[]): T[] => (editorMode ? editorMenu(items, frozen, touch) : items);
  const touch = window.matchMedia?.('(max-width: 719.98px), (pointer: coarse)').matches ?? false;

  $: fileMenuItems = forMode([
    { label: 'New Project', action: 'new', shortcut: `${fileModKey}N` },
    { label: 'Open...', action: 'open', shortcut: `${fileModKey}O` },
    { type: 'separator' },
    { label: 'Save', action: 'save', shortcut: `${fileModKey}S` },
    { label: 'Save As...', action: 'saveAs', shortcut: `⇧${fileModKey}S` },
    { label: 'Version History...', action: 'versionHistory' },
    { type: 'separator' },
    { label: 'Open Scene...', action: 'openScene' },
    { label: 'Save Scene...', action: 'saveScene' },
    { type: 'separator' },
    { label: 'Project Settings...', action: 'projectSettings', shortcut: '⇧⌘,' },
    { label: 'Settings...', action: 'settings', shortcut: '⌘,' },
    { type: 'separator' },
    { label: 'About Cascade', action: 'about' }
  ]);

  $: editMenuItems = forMode([
    { label: 'Undo', action: 'undo', shortcut: '⌘Z', disabled: !canUndo },
    { label: 'Redo', action: 'redo', shortcut: '⇧⌘Z', disabled: !canRedo },
    { type: 'separator' },
    { label: 'Select All', action: 'selectAll', shortcut: '⌘A' },
    { label: 'Deselect All', action: 'deselectAll', shortcut: '⇧⌘A' },
    { type: 'separator' },
    { label: 'Delete Selected', action: 'delete', shortcut: '⌫' }
  ]);

  $: viewMenuItems = forMode([
    ...(editorMode && galleryReachable ? [{ label: 'Gallery', action: 'gallery' }, { type: 'separator' }] : []),
    ...(studioReachable ? [{ label: 'Editor mode', action: 'toggleEditorMode' }, { type: 'separator' }] : []),
    ...(backToEditor ? [{ label: 'Back to Editor', action: 'backToEditor' }, { type: 'separator' }] : []),
    { label: 'Clean Up Layout', action: 'cleanUpLayout', shortcut: '⇧L' },
    { label: 'Center on Nodes', action: 'centerOnNodes', shortcut: 'H' },
    ...(studioReachable ? [{ label: 'Reset Layout', action: 'resetLayout', shortcut: '⇧⌘P' }] : []),
    { type: 'separator' },
    { label: 'Maximize Tab', action: 'maximizeTab', shortcut: '⌘B' },
    { label: 'Presentation Mode', action: 'presentationMode', shortcut: '⌘.' },
    { type: 'separator' },
    { label: 'Focus Graph', action: 'focusGraph', shortcut: '⌘1' },
    { label: 'Focus Viewer', action: 'focusViewer', shortcut: '⌘2' },
    { label: 'Focus Parameters', action: 'focusInspector', shortcut: '⌘3' },
    { label: 'Focus Definition', action: 'focusDefinition', shortcut: '⌘6' },
    { label: 'Focus Log', action: 'focusLog', shortcut: '⌘4' },
    { label: 'Focus Agent', action: 'focusAgent', shortcut: '⌘5' },
    { label: 'Focus Timeline', action: 'focusTimeline', shortcut: '⌘7' }
  ]);
</script>

<svelte:window on:click={handleClickOutside} />

<div class="menu-bar">
  <div class="menu-left">
      <!-- File Menu -->
      <div class="menu-item" class:active={activeMenu === 'file'}>
        <button class="menu-button" on:click={() => handleMenuClick('file')}>
          File
        </button>
        {#if activeMenu === 'file'}
          <div class="dropdown">
            {#each fileMenuItems as item}
              {#if item.type === 'separator'}
                <div class="separator"></div>
              {:else}
                <button
                  class="dropdown-item"
                  on:click={() => item.action && handleMenuItemClick(item.action)}
                >
                  <span class="item-label">{item.label}</span>
                  {#if item.shortcut}
                    <span class="item-shortcut">{item.shortcut}</span>
                  {/if}
                </button>
              {/if}
            {/each}
          </div>
        {/if}
      </div>

      <!-- Edit Menu -->
      <div class="menu-item" class:active={activeMenu === 'edit'}>
        <button class="menu-button" on:click={() => handleMenuClick('edit')}>
          Edit
        </button>
        {#if activeMenu === 'edit'}
          <div class="dropdown">
            {#each editMenuItems as item}
              {#if item.type === 'separator'}
                <div class="separator"></div>
              {:else}
                <button
                  class="dropdown-item"
                  class:disabled={item.disabled}
                  disabled={item.disabled}
                  on:click={() => !item.disabled && item.action && handleMenuItemClick(item.action)}
                >
                  <span class="item-label">{item.label}</span>
                  {#if item.shortcut}
                    <span class="item-shortcut">{item.shortcut}</span>
                  {/if}
                </button>
              {/if}
            {/each}
          </div>
        {/if}
      </div>

    <!-- Create Menu - always shown, opens NodePanel directly -->
    {#if !editorMode}
    <div class="menu-item">
      <button
        class="menu-button"
        bind:this={createButtonElement}
        on:click={handleCreateClick}
      >
        Create
      </button>
    </div>
    {/if}

      <!-- View Menu -->
      <div class="menu-item" class:active={activeMenu === 'view'} hidden={viewMenuItems.length === 0}>
        <button class="menu-button" on:click={() => handleMenuClick('view')}>
          View
        </button>
        {#if activeMenu === 'view'}
          <div class="dropdown">
            {#each viewMenuItems as item}
              {#if item.type === 'separator'}
                <div class="separator"></div>
              {:else}
                <button
                  class="dropdown-item"
                  on:click={() => item.action && handleMenuItemClick(item.action)}
                >
                  <span class="item-label">{item.label}</span>
                  {#if item.shortcut}
                    <span class="item-shortcut">{item.shortcut}</span>
                  {/if}
                </button>
              {/if}
            {/each}
          </div>
        {/if}
      </div>
  </div>

  <div class="menu-center">
    {#if editingName}
      <input
        bind:this={nameInput}
        bind:value={editedName}
        class="name-input"
        type="text"
        on:blur={finishEditingName}
        on:keydown={handleNameKeydown}
      />
    {:else}
      <button class="document-name" disabled={editorMode && frozen} on:click={startEditingName} title="Click to rename">
        {documentName}
      </button>
    {/if}
  </div>

  <div class="menu-right">
    {#if studioReachable}
      <div class="mode-switch" role="group" aria-label="Mode">
        {#each MODES as [target, label]}
          <button
            class="mode-segment"
            aria-pressed={(target === 'editor') === editorMode}
            on:click={() => { const action = modeSwitchAction(target, editorMode, backToEditor); if (action) handleMenuItemClick(action); }}
          >{label}</button>
        {/each}
      </div>
    {/if}
  </div>
</div>

<style>
  .menu-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    height: 32px;
    background: var(--surface-panel);
    border-bottom: 1px solid var(--border-subtle);
    padding: 0 8px;
    user-select: none;
  }

  .menu-left {
    display: flex;
    align-items: center;
    gap: 2px;
  }

  .menu-center {
    position: absolute;
    left: 50%;
    transform: translateX(-50%);
  }

  .menu-right {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  /* Studio | Editor: one click either way, the current mode filled. */
  .mode-switch {
    display: flex;
    border: 1px solid var(--border-divider);
    border-radius: 5px;
    padding: 1px;
    gap: 1px;
  }

  .mode-segment {
    background: transparent;
    border: none;
    border-radius: 3px;
    color: var(--text-secondary);
    font-size: 12px;
    padding: 2px 10px;
    white-space: nowrap;
    cursor: pointer;
  }

  .mode-segment:hover:not([aria-pressed='true']) {
    background: var(--surface-input);
    color: var(--text-bright);
  }

  .mode-segment[aria-pressed='true'] {
    background: var(--accent-alt);
    color: var(--text-on-accent);
    cursor: default;
  }

  @media (pointer: coarse) {
    .mode-segment {
      min-height: 26px;
      padding: 2px 14px;
    }
  }

  .menu-item {
    position: relative;
  }

  .menu-button {
    background: transparent;
    border: none;
    color: var(--text-secondary);
    font-size: 13px;
    padding: 4px 10px;
    border-radius: 4px;
    cursor: pointer;
    transition: background 0.15s;
  }

  .menu-button:hover {
    background: var(--surface-input);
    color: var(--text-bright);
  }

  .menu-item.active .menu-button {
    background: var(--surface-input);
    color: var(--text-bright);
  }

  .dropdown {
    position: absolute;
    top: 100%;
    left: 0;
    min-width: 200px;
    background: var(--surface-raised);
    border: 1px solid var(--border-divider);
    border-radius: 6px;
    padding: 4px 0;
    box-shadow: 0 8px 24px var(--shadow-soft);
    z-index: 1000;
  }

  .dropdown-item {
    display: flex;
    align-items: center;
    width: 100%;
    padding: 6px 12px;
    background: transparent;
    border: none;
    color: var(--text-secondary);
    font-size: 13px;
    text-align: left;
    cursor: pointer;
    transition: background 0.1s;
    gap: 8px;
  }

  .dropdown-item:hover:not(.disabled) {
    background: var(--accent-alt);
    color: var(--text-on-accent);
  }

  .dropdown-item.disabled {
    color: var(--text-faintest);
    cursor: not-allowed;
  }

  .item-label {
    flex: 1;
  }

  .item-shortcut {
    color: var(--text-subtle);
    font-size: 12px;
    margin-left: auto;
    padding-left: 16px;
  }

  .dropdown-item:hover:not(.disabled) .item-shortcut {
    color: var(--text-tint-strong);
  }

  .separator {
    height: 1px;
    background: var(--surface-active);
    margin: 4px 8px;
  }

  .document-name {
    background: transparent;
    border: none;
    color: var(--text-bright);
    font-size: 13px;
    font-weight: 500;
    padding: 4px 12px;
    border-radius: 4px;
    cursor: pointer;
    transition: background 0.15s;
  }

  .document-name:hover {
    background: var(--surface-input);
  }

  .name-input {
    background: var(--surface-input);
    border: 1px solid var(--accent-alt);
    border-radius: 4px;
    color: var(--text-bright);
    font-size: 13px;
    font-weight: 500;
    padding: 3px 11px;
    text-align: center;
    outline: none;
    min-width: 150px;
  }
</style>
