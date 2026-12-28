export const compactInkText = (text: string) => text.normalize('NFKC').replace(/(?<=\d{4}-\d{2}-\d{2})\s+(?=\d{1,2}:)/gu, 'T').replace(/[\s\p{Cf}*_~]/gu, '')
const credentials = /(?:OTP|授权码|安全码|认证码|短信码|校验码|验证码|动态码|口令|密钥|私钥|令牌|访问凭据|API[-_]?token|access[-_]?token|authorization|bearer)(?:号码|内容|值|是|为|[:=]|如下|的){0,5}["'“「]?[a-z0-9+/._=-]{3,}/iu

// Quoted text is still sent to the chat model. Look for actual credentials
// independently of whether the author is asking a question or citing a source.
export function containsCredential(raw: string) {
  const text = compactInkText(raw)
  return credentials.test(text) ||
    /(?:验证码|校验码|短信码|授权码|动态口令|安全码|登录码|密码|密钥|令牌|otp|password|api[-_]?key|bearer|access[-_]?token)["'”」]?(?:是|为|[:=]|如下|的|号码|内容|值){0,5}["'“「【]?[\da-z+/._=-]{3,}|(?:^|[^\d])\d{4,8}(?:是|为)?(?:您|你|本次|本条|此次|登录|的|本次登录|短信){0,4}(?:验证码|动态码|校验码|安全码|登录码)|\b(?:sk|pk)-[a-z0-9_-]{10,}/iu.test(text)
}
