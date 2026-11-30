/**
 * Bind history operations to the current transport, with the history controller
 * supplying the session or permission ID for each row. Settlement stays with
 * the controller that receives transport events.
 */
export function createHistoryActions(request) {
  const decide = (id, { allow, always = false, editedInput, scope, receipt }) => request('resolvePermission', {
    id, allow, always,
    ...(!allow ? { messageKey: 'userDenied' } : editedInput !== undefined ? { editedInput } : {}),
    ...(scope !== undefined ? { scope } : {}),
    ...(receipt !== undefined ? { receipt } : {}),
  });
  return {
    decide,
    answer: (id, answers) => request('resolvePermission', { id, allow: true, answers: answers ?? {} }),
    saveSecret: (requestId, fields) => request('invoke', { op: 'secrets.answerRequest', args: { ...fields, requestId } }),
    stopShell: runId => request('stopShell', { runId }),
    skipShell: (sessionId, runId, skip) => request('skipShell', { sessionId, runId, skip }),
    stopComputer: sessionId => request('computerStop', { sessionId }, { timeoutMs: 8000 }),
    compact: sessionId => request('compactConversation', { sessionId }),
    cancelCompaction: sessionId => request('cancelCompaction', { sessionId }),
    setAutoCompactionOff: (sessionId, off) => request('setConversationAutoCompaction', { sessionId, off }),
    cancelLogin: backend => request('authCancel', { backend }),
    enableChrome: () => request('chromeEnable'),
    consentChrome: () => request('chromeConsent'),
    connectChrome: () => request('chromeConnect'),
    raiseChromeDialog: () => request('chromeRaiseDialog'),
    resumeChrome: sessionId => request('chromeResume', { sessionId }),
    takeOverChrome: (sessionId, viewport) => request('chromeTakeOver', viewport ? { ...viewport, sessionId, by: 'device' } : { sessionId }),
  };
}
