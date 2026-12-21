export function submitPanelTransfer(origin: string, code: string) {
  const form = document.createElement('form')
  form.method = 'post'
  form.action = `${origin}/api/auth/transfer`
  const input = document.createElement('input')
  input.type = 'hidden'
  input.name = 'code'
  input.value = code
  form.append(input)
  document.body.append(form)
  form.submit()
}
