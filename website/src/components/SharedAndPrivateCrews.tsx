/**
 * Settings → Remote Crew's Crews that other people run for you: the Kiro relay's
 * "Shared with me" card. The Private Shared Crews servers this gateway connected
 * to have their own Settings tab (Private servers), where people look for them
 * by name.
 */
import SharedCrewsCards from './SharedCrewsCards'

/** `pageListsPersonalCrews`: the page draws the person's own relay Crews itself,
 *  so the relay card lists only the Crews shared with them (`SharedCrewsCards`). */
export default function SharedAndPrivateCrews({ pageListsPersonalCrews = false }: { pageListsPersonalCrews?: boolean }) {
  return <SharedCrewsCards pageListsPersonalCrews={pageListsPersonalCrews} />
}
