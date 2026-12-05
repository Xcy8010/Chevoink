import type { Request, Response } from 'express'
import { decodeWechatNotification, decodeRefundNotice } from '../lib/wechat-pay.js'
import { receiveWechatRefund } from '../lib/membership-refunds.js'
import { receiveWechatTrade } from '../lib/membership-orders.js'

export async function wechatNotify(req: Request, res: Response) {
  res.set('Cache-Control', 'no-store')
  const headers = new Headers()
  for (const name of ['Wechatpay-Serial', 'Wechatpay-Signature', 'Wechatpay-Timestamp', 'Wechatpay-Nonce']) {
    headers.set(name, req.get(name) ?? '')
  }
  try {
    if (!Buffer.isBuffer(req.body)) throw new Error()
    if (req.path.endsWith('/refund-notify')) {
      const notice = decodeRefundNotice(headers, req.body)
      await receiveWechatRefund(notice.out_refund_no, notice.transaction_id)
    } else await receiveWechatTrade(decodeWechatNotification(headers, req.body))
    res.status(204).end()
  } catch {
    // No acknowledgement until the receipt has been verified and persisted. Do not log the payload.
    res.status(500).json({ code: 'FAIL', message: '暂未确认交易' })
  }
}
