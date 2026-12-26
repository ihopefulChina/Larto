import {
  ApiIcon,
  CameraIcon,
  CodeIcon,
  NetworkIcon,
  PreviewIcon,
  SiteIcon,
  TerminalIcon,
  TrashIcon
} from './icons'

export const toolbarItems = {
  debugger: ['toolbar.devtools', CodeIcon],
  network: ['network.short', NetworkIcon],
  jsapi: ['trace.title', ApiIcon],
  console: ['console.title', TerminalIcon],
  preview: ['toolbar.preview', PreviewIcon],
  cache: ['toolbar.clearCache', TrashIcon],
  capture: ['toolbar.capture', CameraIcon],
  mocks: ['toolbar.mocks', SiteIcon]
} as const
