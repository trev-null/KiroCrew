"""Projects: a structured space above the person's threads.

A project names the repositories its work happens in, carries an optional
description, and owns one chat folder. Every thread and folder filed under that
folder belongs to the project, so threads work exactly as they do in the sidebar;
the project only adds structure around them: the apps it turns on (whose widgets
draw its overview), and the Bots it works with.

The record lives in ``project_spaces.json`` under the data home and is written only
through :mod:`kiro_crew.project_spaces.store`. The dashboard routes are in
:mod:`kiro_crew.dashboard.project_spaces_api`. The code says "project space"
because ``/projects`` and ``/api/projects`` already belong to the Task Runner and
``/api/workspaces`` to agent workspaces; the person reads "Projects" everywhere.
"""
