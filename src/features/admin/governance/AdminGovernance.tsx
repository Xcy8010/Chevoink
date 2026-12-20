import { Navigate, useLocation, useParams, useSearchParams } from 'react-router-dom'
import GovernanceMailStatus from '../GovernanceMailStatus'
import { GovernanceInbox } from './GovernanceInbox'
import { GovernanceRestrictionsView } from './GovernanceRestrictionsView'
import { GovernanceSafetyView } from './GovernanceSafetyView'

export default function AdminGovernance() {
  const { section = 'inbox' } = useParams()
  const [params] = useSearchParams()
  const location = useLocation()
  switch (section) {
    case 'restrictions':
      return (
        <GovernanceRestrictionsView
          key={location.search}
          userId={params.get('userId') ?? undefined}
          sourceId={params.get('sourceId') ?? undefined}
          initialReason={location.state?.reason}
        />
      )
    case 'reconciliation': {
      const query = new URLSearchParams(params)
      query.set('tab', 'cost')
      query.set('reconcile', '1')
      return <Navigate replace to={'/admin/tokens?' + query} />
    }
    case 'mail':
      return <GovernanceMailStatus />
    case 'safety':
      return <GovernanceSafetyView />
    case 'reports':
    case 'appeals':
    case 'usage':
    case 'inbox':
      return (
        <GovernanceInbox
          kind={
            section === 'reports'
              ? 'report'
              : section === 'appeals'
                ? 'appeal'
                : section === 'usage'
                  ? 'usage'
                  : undefined
          }
        />
      )
    default:
      return <Navigate replace to="/admin/governance" />
  }
}
