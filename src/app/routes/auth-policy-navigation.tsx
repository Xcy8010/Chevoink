import { Link } from 'react-router-dom'

export function AuthPolicyLinks({ className }: { className?: string }) {
  return <>
    <Link className={className} to="/legal?kind=terms" state={{ fromAuthPolicy: true }}>服务条款</Link> 与{' '}
    <Link className={className} to="/legal?kind=privacy" state={{ fromAuthPolicy: true }}>隐私政策</Link>
  </>
}
