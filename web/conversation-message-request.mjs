/** Keep the command used for accepting a message at the transport boundary. */
export function requestConversationMessage(request, message, options) {
  return options ? request('sendMessage', message, options) : request('sendMessage', message);
}
