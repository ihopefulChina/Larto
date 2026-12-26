import { emitGuestEvent, requestPageExit } from '@/jsapi/host'
import { useT } from '@/store/app'
import { simulatorActions, useSimulator, type NavItem } from '@/store/simulator'
import { BackIcon, MoreIcon } from './icons'

/** Simulated Feishu H5 container navigation bar (§2.1): Back / Close · title · More. */
export function NavBar({ compact = false }: { compact?: boolean }) {
  const t = useT()
  const navBar = useSimulator((s) => s.navBar)
  const hidden = useSimulator((s) => s.visibility?.hidden)
  const documentId = useSimulator((s) => s.visibility?.documentId)
  const leave = useSimulator((s) => s.pagePolicy.leave)
  const pageTitle = useSimulator((s) => s.title)

  const menu = navBar.menu?.filter((m) => m.text?.trim() || m.imageBase64) ?? []
  // null means the default control. An empty list explicitly removes the buttons.
  // The iOS SDK keeps a system back button when clearing custom left items.
  const back = { icon: 'back' as const, text: t('simulator.back') }
  const systemBack = navBar.showBack && navBar.left?.length === 0
  const left = systemBack ? [back] : (navBar.left ?? (compact && !leave?.back ? [] : [back]))
  const showClose = (!compact || leave?.close) && navBar.showClose && navBar.left === null
  const right = navBar.right ?? (compact ? [] : [{ text: t('simulator.more') }])
  const menuOnly = compact && navBar.right === null && menu.length > 0
  if (compact && !left.length && !right.length && !menuOnly && !showClose) return null

  const openMore = () => {
    const sim = useSimulator.getState()
    if (sim.closed || sim.dialogs.length || sim.imagePreview) return
    const items = [
      ...menu.map((m, i) =>
        m.text?.trim() ? m.text : t('simulator.menuImage').replace('{n}', String(i + 1))
      ),
      t('simulator.refresh')
    ]
    sim.pushDialog({
      type: 'sheet',
      title: '',
      message: '',
      buttons: items,
      menuImages: menu.map((item) => item.imageBase64),
      resolve: ({ buttonIndex: index, cancel }) => {
        const current = useSimulator.getState()
        if (
          cancel ||
          current.visibility?.documentId !== documentId ||
          current.navBar.menu !== navBar.menu
        )
          return
        if (index < menu.length)
          emitGuestEvent('onMenuItemClick', {
            id: menu[index]?.id ?? '',
            text: menu[index]?.text ?? ''
          })
        else simulatorActions.reload()
      }
    })
  }

  const renderItem = (item: NavItem, side: 'left' | 'right', index: number) => {
    const onClick = () => {
      const current = useSimulator.getState()
      if (current.visibility?.documentId !== documentId || current.navBar[side] !== navBar[side])
        return
      if (item.control) {
        emitGuestEvent(side === 'left' ? 'onLeftNavigationBarClick' : 'onRightNavigationBarClick', {
          id: item.id ?? '',
          index: item.sourceIndex ?? index
        })
        return
      }
      if (side === 'left') void requestPageExit('back')
      else openMore()
    }
    return (
      <button
        key={`${side}-${index}`}
        type="button"
        className="navBtn"
        onClick={onClick}
        title={item.imageLabel ?? (item.imageBase64 && !item.text ? item.id : undefined)}
        aria-label={
          item.text
            ? undefined
            : item.imageLabel ||
              item.id ||
              (item.icon === 'back' ? t('simulator.back') : t('simulator.more'))
        }
      >
        {item.imageBase64 ? (
          <img
            src={
              item.imageBase64.startsWith('data:')
                ? item.imageBase64
                : `data:image/png;base64,${item.imageBase64}`
            }
            alt=""
          />
        ) : null}
        {item.icon === 'back' && <BackIcon aria-hidden />}
        {item.text && <span title={item.text}>{item.text}</span>}
      </button>
    )
  }

  return (
    <div className="navigator" inert={!!hidden}>
      <div className="side left">
        {left.map((item, i) => renderItem(item, 'left', i))}
        {showClose && (
          <button type="button" className="navBtn" onClick={() => void requestPageExit('close')}>
            {t('simulator.close')}
          </button>
        )}
      </div>
      {!compact && (
        <div className="title" title={navBar.title || pageTitle}>
          {navBar.title || pageTitle}
        </div>
      )}
      <div className="side right">
        {right.map((item, i) => renderItem(item, 'right', i))}
        {menuOnly && (
          <button
            type="button"
            className="navBtn"
            onClick={openMore}
            aria-label={t('simulator.more')}
          >
            <MoreIcon aria-hidden />
          </button>
        )}
      </div>
    </div>
  )
}
