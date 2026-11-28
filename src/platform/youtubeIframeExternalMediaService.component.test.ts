import { describe, expect, it, vi } from 'vitest'
import type { PlaybackRequestId, VideoId } from '../domain/contracts'
import { canonicalCatalogFixture } from '../test-support/fixtures/catalogs'
import { YouTubeIframeExternalMediaService } from './youtubeIframeExternalMediaService'

interface CapturedOptions {
  videoId?: string
  playerVars: Record<string, string | number>
  events: {
    onReady(): void
    onStateChange(event: { data: number }): void
    onError(): void
  }
}

const installs: Array<{ target: HTMLElement; options: CapturedOptions }> = []
const players: FakeYouTubePlayer[] = []

class FakeYouTubePlayer {
  readonly iframe = document.createElement('iframe')
  readonly playVideo = vi.fn()
  readonly loadVideoById = vi.fn()
  readonly seekTo = vi.fn()
  readonly destroy = vi.fn()
  currentTime = 19

  constructor(target: HTMLElement, readonly options: CapturedOptions) {
    installs.push({ target, options })
    players.push(this)
    queueMicrotask(() => options.events.onReady())
  }

  getCurrentTime(): number {
    return this.currentTime
  }

  getIframe(): HTMLIFrameElement {
    return this.iframe
  }
}

function installApi(): void {
  installs.length = 0
  players.length = 0
  window.YT = {
    Player: FakeYouTubePlayer as never,
    PlayerState: { ENDED: 0, PLAYING: 1, PAUSED: 2 },
  }
}

/** Reproduces YouTube reporting a state in its first message, before `onReady`. */
class EarlyStateYouTubePlayer extends FakeYouTubePlayer {
  constructor(target: HTMLElement, options: CapturedOptions) {
    super(target, options)
    options.events.onStateChange({ data: 1 })
  }
}

function installEarlyStateApi(): void {
  installs.length = 0
  players.length = 0
  window.YT = {
    Player: EarlyStateYouTubePlayer as never,
    PlayerState: { ENDED: 0, PLAYING: 1, PAUSED: 2 },
  }
}

describe('YouTubeIframeExternalMediaService', () => {
  it('resolves a stable video ID and creates an autoplaying controllable player', async () => {
    installApi()
    const service = new YouTubeIframeExternalMediaService(canonicalCatalogFixture)
    const target = document.createElement('div')
    const playlist = canonicalCatalogFixture.collectionPlaylists[0]
    const video = playlist.videos![0]
    const handle = await service.prepare({
      requestId: 'playback-recorded' as PlaybackRequestId,
      playlistId: playlist.id,
      videoId: video.id,
    }, target)

    expect(installs[0].options.videoId).toBe(video.sourceVideoId)
    expect(installs[0].options.playerVars.autoplay).toBe(1)
    expect(installs[0].options.playerVars).not.toHaveProperty('mute')
    expect(installs[0].options.playerVars).not.toHaveProperty('muted')
    expect(handle.startsAutomatically).toBe(true)
    handle.play()
    expect((handle as unknown as { player: FakeYouTubePlayer }).player.playVideo).toHaveBeenCalledOnce()

    const listener = vi.fn()
    handle.subscribeState(listener)
    installs[0].options.events.onStateChange({ data: 1 })
    expect(listener).toHaveBeenCalledWith('playing')
  })

  it('keeps the Android embed autoplaying, unmuted, and inline', async () => {
    installApi()
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
      'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
    )
    const service = new YouTubeIframeExternalMediaService(canonicalCatalogFixture)
    const playlist = canonicalCatalogFixture.collectionPlaylists[0]
    const video = playlist.videos![0]
    const handle = await service.prepare({
      requestId: 'playback-android' as PlaybackRequestId,
      playlistId: playlist.id,
      videoId: video.id,
    }, document.createElement('div'))

    expect(installs[0].options.playerVars).toMatchObject({
      autoplay: 1,
      playsinline: 1,
      rel: 0,
    })
    expect(installs[0].options.playerVars).not.toHaveProperty('mute')
    expect(installs[0].options.playerVars).not.toHaveProperty('muted')
    expect(handle.startsAutomatically).toBe(true)
    vi.restoreAllMocks()
  })

  /**
   * WebKit only starts audible media from a gesture on the media itself, so an
   * autoplaying embed can never start on iOS and just leaves the player
   * looking stuck. The embed is created paused instead, and stays unmuted:
   * muting these recordings would be worse than asking for one tap.
   */
  it('creates a paused, unmuted embed on iOS and reports that it will not self-start', async () => {
    installApi()
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
    )
    const service = new YouTubeIframeExternalMediaService(canonicalCatalogFixture)
    const playlist = canonicalCatalogFixture.collectionPlaylists[0]
    const video = playlist.videos![0]
    const handle = await service.prepare({
      requestId: 'playback-ios' as PlaybackRequestId,
      playlistId: playlist.id,
      videoId: video.id,
    }, document.createElement('div'))

    expect(installs[0].options.videoId).toBe(video.sourceVideoId)
    expect(installs[0].options.playerVars).toMatchObject({
      autoplay: 0,
      playsinline: 1,
      rel: 0,
    })
    expect(installs[0].options.playerVars).not.toHaveProperty('mute')
    expect(installs[0].options.playerVars).not.toHaveProperty('muted')
    expect(handle.startsAutomatically).toBe(false)
    vi.restoreAllMocks()
  })

  /**
   * Auto-advance loads the next video into the player that just finished.
   * `loadVideoById` also starts it, which is the point: that player's media
   * element already carries the user's gesture, so no second tap is needed.
   */
  it('continues inside the running player and keeps the continued request retryable', async () => {
    installApi()
    const service = new YouTubeIframeExternalMediaService(canonicalCatalogFixture)
    const playlist = canonicalCatalogFixture.collectionPlaylists[0]
    const [video, next] = playlist.videos!
    const handle = await service.prepare({
      requestId: 'playback-first' as PlaybackRequestId,
      playlistId: playlist.id,
      videoId: video.id,
    }, document.createElement('div'))

    const continued = handle.continueWith!({
      requestId: 'playback-second' as PlaybackRequestId,
      playlistId: playlist.id,
      videoId: next.id,
    })

    expect(continued).toBe(true)
    expect(players[0].loadVideoById).toHaveBeenCalledWith(next.sourceVideoId)
    // The same player carried on: no second embed was installed.
    expect(installs).toHaveLength(1)
    expect(handle.selectedVideoId).toBe(next.id)
    expect(handle.requestId).toBe('playback-second')

    // A retry of the continued request rebuilds that video, not the first one.
    const retried = await service.retry('playback-second' as PlaybackRequestId)
    expect(installs).toHaveLength(2)
    expect(installs[1].options.videoId).toBe(next.sourceVideoId)
    expect(retried.selectedVideoId).toBe(next.id)
  })

  it('declines to continue with a video outside the playlist', async () => {
    installApi()
    const service = new YouTubeIframeExternalMediaService(canonicalCatalogFixture)
    const playlist = canonicalCatalogFixture.collectionPlaylists[0]
    const handle = await service.prepare({
      requestId: 'playback-only' as PlaybackRequestId,
      playlistId: playlist.id,
      videoId: playlist.videos![0].id,
    }, document.createElement('div'))

    expect(handle.continueWith!({
      requestId: 'playback-elsewhere' as PlaybackRequestId,
      playlistId: playlist.id,
      videoId: 'video:not-in-this-playlist' as VideoId,
    })).toBe(false)
    expect(handle.selectedVideoId).toBe(playlist.videos![0].id)
  })

  it('replays a state observed before the subscriber attaches', async () => {
    installEarlyStateApi()
    const service = new YouTubeIframeExternalMediaService(canonicalCatalogFixture)
    const playlist = canonicalCatalogFixture.collectionPlaylists[0]
    const video = playlist.videos![0]
    const handle = await service.prepare({
      requestId: 'playback-early-state' as PlaybackRequestId,
      playlistId: playlist.id,
      videoId: video.id,
    }, document.createElement('div'))

    const listener = vi.fn()
    handle.subscribeState(listener)

    expect(listener).toHaveBeenCalledWith('playing')
    expect(listener).toHaveBeenCalledOnce()
  })

  it('uses the canonical playlist identifier for non-autoplay fallback', async () => {
    installApi()
    const service = new YouTubeIframeExternalMediaService(canonicalCatalogFixture)
    const playlist = canonicalCatalogFixture.standalonePlaylists[0]
    await service.prepare({
      requestId: 'playback-embed' as PlaybackRequestId,
      playlistId: playlist.id,
    }, document.createElement('div'))

    expect(installs[0].options.videoId).toBeUndefined()
    expect(installs[0].options.playerVars).toMatchObject({
      autoplay: 0,
      listType: 'playlist',
      list: playlist.youtubePlaylistId,
    })
  })
})


describe('YouTubeIframeExternalMediaService failures', () => {
  it('reports a player error that occurs after the handle is ready', async () => {
    installApi()
    const service = new YouTubeIframeExternalMediaService(canonicalCatalogFixture)
    const playlist = canonicalCatalogFixture.collectionPlaylists[0]
    const video = playlist.videos![0]
    const handle = await service.prepare({
      requestId: 'playback-post-ready-error' as PlaybackRequestId,
      playlistId: playlist.id,
      videoId: video.id,
    }, document.createElement('div'))
    const listener = vi.fn()
    handle.subscribeState(listener)

    installs[0].options.events.onError()

    expect(listener).toHaveBeenCalledWith('failed')
  })

  it('hands Android an intent URI that falls back to the canonical watch URL', async () => {
    installApi()
    const assign = vi.fn()
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
      'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 Chrome/131.0.0.0 Mobile Safari/537.36',
    )
    vi.spyOn(window, 'location', 'get').mockReturnValue({
      ...window.location,
      assign,
    } as unknown as Location)
    const open = vi.spyOn(window, 'open').mockImplementation(() => null)
    const service = new YouTubeIframeExternalMediaService(canonicalCatalogFixture)
    const playlist = canonicalCatalogFixture.collectionPlaylists[0]
    const video = playlist.videos![0]

    await service.openExternally({
      requestId: 'playback-external-android' as PlaybackRequestId,
      playlistId: playlist.id,
      videoId: video.id,
    })

    const watchUrl = `https://www.youtube.com/watch?v=${encodeURIComponent(video.sourceVideoId)}`
    expect(open).not.toHaveBeenCalled()
    expect(assign).toHaveBeenCalledWith(
      `intent://www.youtube.com/watch?v=${encodeURIComponent(video.sourceVideoId)}`
      + '#Intent;scheme=https;package=com.google.android.youtube'
      + `;S.browser_fallback_url=${encodeURIComponent(watchUrl)};end`,
    )
    vi.restoreAllMocks()
  })

  it('opens only a canonical video or playlist target externally', async () => {
    installApi()
    const open = vi.spyOn(window, 'open').mockImplementation(() => null)
    const service = new YouTubeIframeExternalMediaService(canonicalCatalogFixture)
    const playlist = canonicalCatalogFixture.collectionPlaylists[0]
    const video = playlist.videos![0]

    await service.openExternally({
      requestId: 'playback-external' as PlaybackRequestId,
      playlistId: playlist.id,
      videoId: video.id,
    })

    expect(open).toHaveBeenCalledWith(
      `https://www.youtube.com/watch?v=${encodeURIComponent(video.sourceVideoId)}`,
      '_blank',
      'noopener,noreferrer',
    )
    open.mockRestore()
  })
})
