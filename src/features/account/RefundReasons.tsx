import { useState } from 'react'

const buyer = ['买错套餐或额度包','重复购买','功能不符合预期','使用时遇到问题','暂时不需要']
const admin = ['无法核实账单信息，请联系客服','本期已结束，没有剩余价值','申请信息不完整，请联系客服补充']
export default function RefundReasons({reject,onChange}:{reject?:boolean;onChange:(reason:string)=>void}) {
  const [checked,setChecked] = useState<string[]>([])
  const [text,setText] = useState('')
  function update(values:string[],extra:string) {
    setChecked(values)
    setText(extra)
    const custom = values.includes('其他')
    onChange(custom && extra.trim().length<2 ? '' :
      values.map(v=>v==='其他'?'其他 · '+extra.trim():v).join('；'))
  }
  return <fieldset className="refund-options">
    <legend>{reject?'拒绝理由（用户可见）':'退款原因（可多选）'}</legend>
    {[...(reject?admin:buyer),'其他'].map(option=><label key={option}>
      <input name="refund-reason" type={reject?'radio':'checkbox'} checked={checked.includes(option)}
        onChange={e=>update(reject?[option]:e.target.checked?[...checked,option]:checked.filter(v=>v!==option),text)}/>
      {option}</label>)}
    {checked.includes('其他') && <label className="refund-reason"><textarea rows={3} maxLength={400} value={text}
      aria-label="其他原因" placeholder="请填写具体原因，至少两个字。请勿填写密码或银行卡号。"
      onChange={e=>update(checked,e.target.value)} /></label>}
  </fieldset>
}
