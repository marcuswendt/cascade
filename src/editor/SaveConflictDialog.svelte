<!--
  Shown when a save was refused because the file changed since it was opened.
  Nothing has been written at that point, and closing keeps it that way.
-->
<script lang="ts">
  import { createEventDispatcher } from 'svelte';
  import DialogFrame from './DialogFrame.svelte';
  import { copyNameOf } from './projectGraphApi';

  type Choice = 'theirs' | 'copy';

  export let file: string;
  /** The file is gone rather than changed, so there is no "theirs" to take. */
  export let deleted = false;
  /** Carries the choice out. `copy` is the name my version was really saved under. Throws when it could not be saved. */
  export let choose: (choice: Choice, copyName: string) => Promise<{ copy: string; problem?: string }>;

  const dispatch = createEventDispatcher();

  let copyName = copyNameOf(file, new Date());
  let busy = false;
  let error = '';
  let done: { choice: Choice; copy: string } | null = null;

  async function run(choice: Choice) {
    busy = true;
    error = '';
    try {
      const { copy, problem } = await choose(choice, copyName);
      if (problem) {
        error = `${problem} A copy from a moment ago is in ${copy}.`;
        copyName = copyNameOf(file, new Date());
      } else done = { choice, copy };
    } catch (err) {
      error = `Your version could not be saved as a copy, so nothing was changed: ${err instanceof Error ? err.message : String(err)}`;
    } finally {
      busy = false;
    }
  }

  function close() {
    if (!busy) dispatch('close');
  }
</script>

<svelte:window on:keydown={(event) => { if (event.key === 'Escape') close(); }} />

<DialogFrame title="This graph changed on disk" titleId="save-conflict-title" on:close={close}>
  <div class="dialog-body">
    {#if done}
      <p>Your version is saved in <code>{done.copy}</code>.</p>
      <p>
        {#if done.choice === 'theirs'}
          You are now looking at the version of <code>{file}</code> that was on disk.
        {:else}
          You are now working in that copy.{#if !deleted}{' '}<code>{file}</code> keeps the other version.{/if}
        {/if}
      </p>
      <div class="end"><button on:click={close}>OK</button></div>
    {:else}
      <p>
        An agent, the command line or another window {deleted ? 'deleted or moved' : 'changed'}
        <code>{file}</code> since you opened it. Nothing has been overwritten.
      </p>
      {#if !deleted}
        <div class="choice">
          <button disabled={busy} on:click={() => run('theirs')}>Take theirs</button>
          <span>Saves your version as <code>{copyName}</code>, then opens the one on disk.</span>
        </div>
      {/if}
      <div class="choice">
        <button disabled={busy} on:click={() => run('copy')}>Save mine as a copy</button>
        <span>
          Saves your version as <code>{copyName}</code> and carries on in it.
          {#if !deleted}<code>{file}</code> keeps theirs.{/if}
        </span>
      </div>
      {#if error}<p class="error" role="alert">{error}</p>{/if}
      <p class="footnote">Close this to decide later. Your work stays open and unsaved.</p>
    {/if}
  </div>
</DialogFrame>

<style>
  .dialog-body {
    padding: 14px 16px 16px;
    overflow-y: auto;
    font-size: 12px;
    line-height: 1.5;
    color: var(--text-secondary);
  }

  p {
    margin: 0 0 12px;
  }

  code {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    color: var(--syntax-variable);
    overflow-wrap: anywhere;
  }

  .choice {
    display: grid;
    grid-template-columns: 150px 1fr;
    gap: 12px;
    align-items: center;
    padding: 10px 0;
    border-top: 1px solid var(--border-subtle);
  }

  button {
    background: var(--accent-alt-deep);
    border: none;
    border-radius: 4px;
    color: var(--text-on-accent);
    cursor: pointer;
    font-size: 12px;
    padding: 6px 12px;
  }

  button:hover:not(:disabled) {
    background: var(--accent-alt-hover);
  }

  button:disabled {
    opacity: 0.5;
    cursor: default;
  }

  .error {
    margin: 4px 0 12px;
    color: var(--status-error-soft);
  }

  .footnote {
    margin: 0;
    padding-top: 10px;
    border-top: 1px solid var(--border-subtle);
    color: var(--text-dim);
  }

  .end {
    text-align: right;
  }
</style>
