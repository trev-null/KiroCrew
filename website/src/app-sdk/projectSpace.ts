/**
 * The project an app widget is drawn on (`contributes.projectWidgets`).
 *
 * The dashboard mounts a widget's `entry` through the ordinary app host and wraps it
 * in this context, so the widget reads which project it serves without any request
 * of its own: the name, the description, the repositories and the chat folder its
 * threads are filed in. Outside a project (a routed page, a side-panel tab) the hook
 * answers `null`, so one bundle can serve both.
 *
 * The value is a copy the host builds for each render. It carries no Bot names and
 * no other app's settings: a widget learns only what it needs to work in the project.
 */
import { createContext, useContext } from 'react'

export interface AppProjectSpaceRepo {
  /** The repository's directory on the machine running the gateway. */
  path: string
  name: string
  /** The chat folder threads in this repository are filed into. */
  folderId: string
}

export interface AppProjectSpace {
  id: string
  name: string
  description: string
  /** The project's own chat folder. Pass it as `folderId` to a chat launch to file
   *  a new thread under the project. */
  folderId: string
  repos: AppProjectSpaceRepo[]
  /** Where the widget is drawn: a card on the overview, or its own tab. */
  placement: 'overview' | 'tab'
}

export const ProjectSpaceContext = createContext<AppProjectSpace | null>(null)

/** The project this widget is drawn on, or `null` outside a project. */
export function useProjectSpace(): AppProjectSpace | null {
  return useContext(ProjectSpaceContext)
}
