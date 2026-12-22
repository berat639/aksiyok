import { describe, expect, test } from 'bun:test'
import { generateWhatsAppReply } from './whatsapp-live'

describe('generateWhatsAppReply structured history', () => {
  test('geçmiş mesajları systemInstruction yerine yapılandırılmış contents dizisine aktarır', async () => {
    let capturedCall: { contents?: unknown; config?: { systemInstruction?: string } } | null = null
    const mockAi = {
      models: {
        generateContent: async (args: { contents?: unknown; config?: { systemInstruction?: string } }) => {
          capturedCall = args
          return { text: 'Tabii, size yardımcı olayım.', functionCalls: [] }
        },
      },
    } as any

    const reply = await generateWhatsAppReply(
      {
        model: 'gemini-3.8-live',
        systemPrompt: 'Kanal: WhatsApp. İşletme: Test İşletme.',
        history: [
          { role: 'user', text: 'Merhaba' },
          { role: 'model', text: 'Merhaba, nasıl yardımcı olabilirim?' },
          { role: 'assistant', text: 'Saat seçebilirsiniz.' },
          { role: 'user', text: 'Yarın 14:00 uygun mu?' },
        ],
        text: 'Yarın 14:00 uygun mu?',
        tools: [],
        executeTool: async () => ({}),
      },
      mockAi,
    )

    expect(reply).toBe('Tabii, size yardımcı olayım.')
    expect(capturedCall).not.toBeNull()
    const sys = capturedCall!.config?.systemInstruction || ''
    expect(sys).toContain('Kanal: WhatsApp. İşletme: Test İşletme.')
    expect(sys).not.toContain('"role":"user"')
    expect(sys).not.toContain('Merhaba, nasıl yardımcı olabilirim?')

    const contents = capturedCall!.contents as Array<{ role: string; parts: Array<{ text: string }> }>
    expect(contents).toHaveLength(3)
    expect(contents[0]).toEqual({ role: 'user', parts: [{ text: 'Merhaba' }] })
    expect(contents[1]).toEqual({
      role: 'model',
      parts: [{ text: 'Merhaba, nasıl yardımcı olabilirim?\nSaat seçebilirsiniz.' }],
    })
    expect(contents[2]).toEqual({ role: 'user', parts: [{ text: 'Yarın 14:00 uygun mu?' }] })
  })

  test('birincil model 503 hatası verdiğinde otomatik olarak yedek modele geçer', async () => {
    const triedModels: string[] = []
    const mockAi = {
      models: {
        generateContent: async (args: { model: string }) => {
          triedModels.push(args.model)
          if (triedModels.length === 1) {
            const err = new Error('This model is currently experiencing high demand') as Error & { status?: number }
            err.status = 503
            throw err
          }
          return { text: 'Yedek modelden yanıt geldi.', functionCalls: [] }
        },
      },
    } as any

    const reply = await generateWhatsAppReply(
      {
        model: 'gemini-3.8-live',
        textModel: 'gemini-3.8-flash',
        systemPrompt: 'Kanal: WhatsApp.',
        history: [],
        text: 'Merhaba',
        tools: [],
        executeTool: async () => ({}),
      },
      mockAi,
    )

    expect(reply).toBe('Yedek modelden yanıt geldi.')
    expect(triedModels).toEqual(['gemini-3.8-flash', 'gemini-3.5-flash-lite'])
  })

  test('model yanıt vermeyip zaman aşımına uğradığında askıda kalmaz ve yedek modele geçer', async () => {
    const prevTimeout = process.env.WHATSAPP_AI_TIMEOUT_MS
    process.env.WHATSAPP_AI_TIMEOUT_MS = '2000'
    const triedModels: string[] = []
    try {
      const mockAi = {
        models: {
          generateContent: async (args: { model: string; config?: { abortSignal?: AbortSignal } }) => {
            triedModels.push(args.model)
            if (triedModels.length === 1) {
              return new Promise((_resolve, reject) => {
                args.config?.abortSignal?.addEventListener('abort', () => reject(new Error('The operation was aborted.')))
              })
            }
            return { text: 'Zaman aşımı sonrası yedek model yanıtladı.', functionCalls: [] }
          },
        },
      } as any

      const reply = await generateWhatsAppReply(
        {
          model: 'gemini-3.8-live',
          textModel: 'gemini-3.8-flash',
          systemPrompt: 'Kanal: WhatsApp.',
          history: [],
          text: 'Selam',
          tools: [],
          executeTool: async () => ({}),
        },
        mockAi,
      )

      expect(reply).toBe('Zaman aşımı sonrası yedek model yanıtladı.')
      expect(triedModels).toEqual(['gemini-3.8-flash', 'gemini-3.5-flash-lite'])
    } finally {
      if (prevTimeout === undefined) delete process.env.WHATSAPP_AI_TIMEOUT_MS
      else process.env.WHATSAPP_AI_TIMEOUT_MS = prevTimeout
    }
  })
})
