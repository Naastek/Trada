import { useEffect, useState } from 'react'
import { Button } from '@trada/ui/controls'
import { formatDateTime } from '@trada/ui/format'
import { ErrorState, LoadingState } from '@trada/ui/states'
import { Panel } from '@trada/ui/surfaces'
import { listTrustedDevices, removeTrustedDevice, requestErrorMessage, type TrustedDevice } from '../api'
import { platformTrustedDevicesCache } from '../dataCache'
import { PASSAUTH_TIME_ZONE } from '../routes/passAuthModel'

function formatTime(value: string) {
  return formatDateTime(value, { timeZone: PASSAUTH_TIME_ZONE })
}

export function TrustedDevicesPanel({ onCurrentDeviceRemoved }: { onCurrentDeviceRemoved: () => void }) {
  const [devices, setDevices] = useState<TrustedDevice[] | null>(() => platformTrustedDevicesCache.read())
  const [error, setError] = useState('')
  const [reload, setReload] = useState(0)
  const [removingId, setRemovingId] = useState<string | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    void listTrustedDevices(controller.signal).then(({ devices: result }) => {
      if (!controller.signal.aborted) {
        platformTrustedDevicesCache.write(result)
        setDevices(result)
      }
    }).catch((cause: unknown) => {
      if (!controller.signal.aborted && !platformTrustedDevicesCache.read()) {
        setError(requestErrorMessage(cause, '无法加载信任设备'))
      }
    })
    return () => controller.abort()
  }, [reload])

  async function remove(device: TrustedDevice) {
    setError('')
    setRemovingId(device.id)
    try {
      const result = await removeTrustedDevice(device.id)
      if (result.current) {
        onCurrentDeviceRemoved()
      } else {
        setDevices((previous) => {
          const next = previous?.filter((entry) => entry.id !== device.id) ?? null
          if (next) platformTrustedDevicesCache.write(next)
          return next
        })
      }
    } catch (cause) {
      setError(requestErrorMessage(cause, '无法移除信任设备'))
    } finally {
      setRemovingId(null)
    }
  }

  return (
    <div className="trusted-devices-panel">
      <Panel title="信任设备">
        <p className="summary-copy">移除设备后，该浏览器或已安装的 Trada 需要重新登录。</p>
        {error ? <ErrorState message={error} action={<Button onClick={() => {
          setError('')
          setReload((value) => value + 1)
        }}>刷新设备</Button>} /> : null}
        {devices === null && !error ? <LoadingState message="正在加载信任设备" /> : null}
        {devices?.length === 0 ? <p className="summary-copy">暂无信任设备。</p> : null}
        {devices?.length ? <ul className="trusted-devices">
          {devices.map((device) => (
            <li key={device.id}>
              <div>
                <strong>{device.name}{device.current ? '（当前设备）' : ''}</strong>
                <small>最近使用 <time dateTime={device.lastActivityAt}>{formatTime(device.lastActivityAt)}</time></small>
                <small>到期时间 <time dateTime={device.expiresAt}>{formatTime(device.expiresAt)}</time></small>
              </div>
              <Button disabled={removingId !== null} loading={removingId === device.id} loadingLabel="正在移除"
                onClick={() => void remove(device)}>
                {device.current ? '移除并退出' : '移除设备'}
              </Button>
            </li>
          ))}
        </ul> : null}
      </Panel>
    </div>
  )
}
