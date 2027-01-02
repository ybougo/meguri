<script lang="ts">
  import { tr } from "$lib/i18n/i18n.svelte";
  import { askText } from "$lib/state/confirm.svelte";
  import type { ChiefRequest, Repos } from "$lib/state/repos.svelte";

  interface Props {
    repos: Repos;
    /** 作業案の確認を待っている依頼 */
    request: ChiefRequest;
  }
  let { repos, request }: Props = $props();

  /** 承認の処理をしている作業案（続けて押せないように） */
  let approving = $state<number | null>(null);

  async function approve() {
    const plan = request.plan;
    if (!plan || approving !== null) return;
    approving = plan.id;
    try {
      await repos.approvePlan(request.key, plan.id);
    } finally {
      approving = null;
    }
  }

  async function reject() {
    const plan = request.plan;
    if (!plan) return;
    const comment = await askText(tr("「{0}」の作業案を差し戻します。直してほしいこと（任意）", plan.title), "", {
      ok: tr("差し戻す"),
      multiline: true,
    });
    if (comment !== null) await repos.rejectPlan(request.key, plan.id, comment);
  }
</script>

<div class="actions">
  <button class="primary" disabled={approving !== null} onclick={approve}>{tr("承認して始める")}</button>
  <button disabled={approving !== null} onclick={reject}>{tr("差し戻す")}</button>
</div>

<style>
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .primary {
    border-color: var(--accent);
    color: var(--accent);
  }
</style>
