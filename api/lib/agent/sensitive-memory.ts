const sensitiveMemory = /(?:身份证|密码|密钥|住址|地址|电话|手机号|银行卡|病历|诊断|政治倾向|性取向|宗教)|[a-z\d._%+-]+@[a-z\d.-]+\.\w{2,}|\d{6,}/iu
export function isSensitiveMemory(text: string): boolean {
  return sensitiveMemory.test(text)
}
