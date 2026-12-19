/**
 * Settings → Remote Crew's Crews that other people run for you: the Kiro relay's
 * "Shared with me" card, then the Private Shared Crews servers this gateway
 * connected to. Each hides itself on its own rule, so either can show alone.
 */
import SharedCrewsCards from './SharedCrewsCards'
import PrivateServersSection from './PrivateServersSection'

/** `pageListsPersonalCrews`: the page draws the person's own relay Crews itself,
 *  so the relay card lists only the Crews shared with them (`SharedCrewsCards`). */
export default function SharedAndPrivateCrews({ pageListsPersonalCrews = false }: { pageListsPersonalCrews?: boolean }) {
  return (
    <>
      <SharedCrewsCards pageListsPersonalCrews={pageListsPersonalCrews} />
      <PrivateServersSection />
    </>
  )
}
