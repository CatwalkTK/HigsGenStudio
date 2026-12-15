// A missing balance is not zero and, in particular, is not permission to spend.
export const creditAmount = (value) => {
  if (typeof value !== 'number' && !(typeof value === 'string' && value.trim())) return null;
  const credits = Number(value);
  return Number.isFinite(credits) && credits >= 0 ? credits : null;
};

export const readBilling = async (session) => {
  const [workspaces, account] = await Promise.all([session.listWorkspaces?.() ?? [], session.balance()]);
  const selectedWorkspace = workspaces.find((item) => item?.is_selected === true) ?? null;
  // Never substitute the personal wallet for a selected team that omitted its balance.
  const credits = creditAmount(selectedWorkspace ? selectedWorkspace.credits : account?.credits);
  return {
    workspaces, selectedWorkspace,
    account: { ...account, credits, subscription_plan_type: selectedWorkspace?.plan_type ?? account?.subscription_plan_type ?? account?.plan ?? null },
  };
};

export const remainingCredits = (execution) => {
  const pending = execution.tasks.filter((task) => task.type.startsWith('generate-') &&
    ['quoted', 'queued', 'running'].includes(task.status) && !task.checkpoint?.jobId);
  if (pending.some((task) => !task.quote?.live || creditAmount(task.quote.credits) === null)) {
    throw new Error('未生成カットの見積りが不完全です。再見積りしてください。');
  }
  return Math.round(pending.reduce((sum, task) => sum + Number(task.quote.credits), 0) * 1000) / 1000;
};
