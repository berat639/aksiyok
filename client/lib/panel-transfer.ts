export function submitPanelTransfer(origin: string, code: string, target?: string, channel?: 'google') {
  const form = document.createElement('form')
  form.method = 'post'
  form.action = `${origin}/api/auth/transfer`
  const input = document.createElement('input')
  input.type = 'hidden'
  input.name = 'code'
  input.value = code
  form.append(input)
  if (target) {
    const targetInput = document.createElement('input')
    targetInput.type = 'hidden'
    targetInput.name = 'target'
    targetInput.value = target
    form.append(targetInput)
  }
  if (channel) {
    const channelInput = document.createElement('input')
    channelInput.type = 'hidden'
    channelInput.name = 'channel'
    channelInput.value = channel
    form.append(channelInput)
  }
  document.body.append(form)
  form.submit()
}
