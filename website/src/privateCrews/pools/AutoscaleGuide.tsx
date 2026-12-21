/**
 * How to autoscale a pool on ECS, EKS or EC2: the steps per platform and the
 * deploy files they use. The commands themselves come with the tokens a pool's
 * Add runners dialog mints, because they carry the token.
 */
import { useState } from 'react'
import SegmentedControl from '../../components/SegmentedControl'
import { i18nT } from '../../i18n/t'

type Platform = 'ecs' | 'eks' | 'ec2'

/** Where each platform's files live in the repository. */
const FILES: Record<Platform, string> = {
  ecs: 'deploy/private-crews/runner-pools/ecs',
  eks: 'deploy/private-crews/runner-pools/eks',
  ec2: 'deploy/private-crews/runner-pools/ec2',
}

function steps(platform: Platform): string[] {
  switch (platform) {
    case 'ecs': return [
      i18nT('privateCrews.pools.guide_ecs_1'),
      i18nT('privateCrews.pools.guide_ecs_2'),
      i18nT('privateCrews.pools.guide_ecs_3'),
    ]
    case 'eks': return [
      i18nT('privateCrews.pools.guide_eks_1'),
      i18nT('privateCrews.pools.guide_eks_2'),
      i18nT('privateCrews.pools.guide_eks_3'),
    ]
    default: return [
      i18nT('privateCrews.pools.guide_ec2_1'),
      i18nT('privateCrews.pools.guide_ec2_2'),
      i18nT('privateCrews.pools.guide_ec2_3'),
    ]
  }
}

export function AutoscaleGuide() {
  const [platform, setPlatform] = useState<Platform>('ecs')
  return (
    <section
      aria-label={i18nT('privateCrews.pools.guide_title')}
      className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4"
      data-testid="autoscale-guide"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="m-0 text-[14px] font-semibold text-text-strong">{i18nT('privateCrews.pools.guide_title')}</h3>
        <SegmentedControl<Platform>
          layoutId="pcs-autoscale-platform"
          collapse={false}
          value={platform}
          onChange={setPlatform}
          ariaLabel={i18nT('privateCrews.pools.guide_platform')}
          segments={[
            { key: 'ecs', label: 'ECS' },
            { key: 'eks', label: 'EKS' },
            { key: 'ec2', label: 'EC2' },
          ]}
        />
      </div>
      <ol className="m-0 flex list-decimal flex-col gap-1.5 pl-5 text-[13px] text-text" data-testid="autoscale-steps">
        {steps(platform).map(step => <li key={step}>{step}</li>)}
      </ol>
      <div className="flex min-w-0 flex-wrap items-center gap-2 text-[12px] text-muted">
        <span>{i18nT('privateCrews.pools.guide_files')}</span>
        <code className="min-w-0 truncate rounded bg-bg-elevated px-1.5 py-0.5 font-mono text-text-strong">{FILES[platform]}</code>
      </div>
    </section>
  )
}
