#!/usr/bin/env python3
"""Validate a cut-only manifest, or explicitly assemble it in a NEW Resolve project.

No third-party Python packages. --check (the default) never imports Resolve's API.
Real Resolve integration is not yet certified; --apply verifies the API readback.
API reference: https://raw.githubusercontent.com/samuelgursky/davinci-resolve-mcp/main/docs/reference/resolve_scripting_api.txt
"""
import argparse
import contextlib
import importlib
import json
import math
import os
from pathlib import Path
import re
import sys
import uuid


class ImportFailure(ValueError):
    pass


def require(condition, message):
    if not condition:
        raise ImportFailure(message)


def integer(value, minimum=0):
    return type(value) is int and value >= minimum


def frame(seconds, fps):
    require(type(seconds) in (int, float) and math.isfinite(seconds) and seconds >= 0,
            'Source seconds must be finite nonnegative numbers.')
    value = seconds * fps
    require(abs(value - round(value)) < 0.00001, 'Source trim must lie on an exact frame boundary.')
    return round(value)


def validate_manifest(data):
    require(isinstance(data, dict), 'Manifest must be an object.')
    require(type(data.get('schemaVersion')) is int and data['schemaVersion'] == 1 and data.get('kind') == 'higsgen-resolve-assembly',
            'Unsupported manifest schema/kind.')
    require(isinstance(data.get('blockers'), list), 'blockers must be a list.')
    require(not data['blockers'], 'Manifest contains blockers: ' + json.dumps(data['blockers'], ensure_ascii=False))
    require(isinstance(data.get('warnings'), list), 'warnings must be a list.')
    require(isinstance(data.get('name'), str) and data['name'].strip(), 'name is required.')
    require(integer(data.get('revision')), 'revision must be a nonnegative integer.')
    require(integer(data.get('fps')) and data['fps'] in (24, 25, 30, 50, 60), 'Only integer 24/25/30/50/60 fps is supported.')
    canvas = data.get('canvas')
    require(isinstance(canvas, dict) and integer(canvas.get('width'), 1) and integer(canvas.get('height'), 1),
            'canvas width/height must be positive integers.')
    require(isinstance(data.get('sourceTimeline'), dict), 'sourceTimeline snapshot is required.')
    clips = data.get('clips')
    require(isinstance(clips, list) and clips, 'At least one clip is required.')
    cursor, ids = 0, set()
    for clip in clips:
        require(isinstance(clip, dict), 'Each clip must be an object.')
        scene_id = clip.get('sceneId')
        require(isinstance(scene_id, str) and scene_id and scene_id not in ids, 'sceneId must be nonempty and unique.')
        ids.add(scene_id)
        require(isinstance(clip.get('name'), str), 'Clip name is required.')
        path = clip.get('path')
        require(isinstance(path, str) and Path(path).is_absolute(), f'{scene_id}: media path must be absolute.')
        require(Path(path).is_file() and os.access(path, os.R_OK), f'{scene_id}: media file is missing or unreadable: {path}')
        require(Path(path).stat().st_size > 0, f'{scene_id}: media file is empty: {path}')
        require(type(clip.get('muted')) is bool, f'{scene_id}: muted must be boolean.')
        require(integer(clip.get('recordFrame')) and clip['recordFrame'] == cursor,
                f'{scene_id}: only contiguous, ordered cuts without gaps/overlaps are supported.')
        require(integer(clip.get('durationFrames'), 1), f'{scene_id}: invalid durationFrames.')
        start = frame(clip.get('sourceInSeconds'), data['fps'])
        end = frame(clip.get('sourceOutSeconds'), data['fps'])
        require(end - start == clip['durationFrames'], f'{scene_id}: source range must equal durationFrames (no retiming).')
        cursor += clip['durationFrames']
    require(integer(data.get('totalFrames'), 1) and data['totalFrames'] == cursor, 'totalFrames does not match the cuts.')
    return data


def connect_resolve():
    api_root = Path(os.environ.get('RESOLVE_SCRIPT_API',
        '/Library/Application Support/Blackmagic Design/DaVinci Resolve/Developer/Scripting'))
    modules = api_root / 'Modules'
    if modules.is_dir():
        sys.path.insert(0, str(modules))
    try:
        module = importlib.import_module('DaVinciResolveScript')
        resolve = module.scriptapp('Resolve')
    except Exception as exc:
        raise ImportFailure('Resolve scripting API unavailable. Install/configure the official API and '
                            'RESOLVE_SCRIPT_API / RESOLVE_SCRIPT_LIB, then run Resolve with local scripting enabled. '
                            + str(exc)) from exc
    require(resolve is not None, 'Cannot connect to Resolve. Run Resolve with local scripting enabled.')
    return resolve


def number(value, label):
    try:
        result = float(value)
    except (ValueError, TypeError):
        raise ImportFailure(f'Missing or invalid Resolve metadata: {label} = {value!r}')
    require(math.isfinite(result), f'Invalid Resolve metadata: {label}')
    return result


def inspect_media(item, path, data):
    props = item.GetClipProperty()
    require(isinstance(props, dict), f'Cannot read media metadata: {path}')
    require(os.path.realpath(props.get('File Path', '')) == os.path.realpath(path), 'Imported media path mismatch.')
    fps = number(props.get('FPS'), 'FPS')
    require(abs(fps - data['fps']) < 0.00001, f'{path}: source FPS {fps} differs from timeline FPS {data["fps"]}; conform first.')
    frames = number(props.get('Frames'), 'Frames')
    require(frames > 0 and frames.is_integer(), f'{path}: invalid source frame count.')
    resolution = re.fullmatch(r'\s*(\d+)\s*[xX]\s*(\d+)\s*', str(props.get('Resolution', '')))
    require(resolution and tuple(map(int, resolution.groups())) == (data['canvas']['width'], data['canvas']['height']),
            f'{path}: source resolution does not match canvas; conform first.')
    # Resolve's clip-property names are version dependent; fail rather than silently discard audio.
    require('Audio Ch' in props or 'Audio Channels' in props, f'{path}: cannot determine embedded audio channels.')
    channels = number(props.get('Audio Ch', props.get('Audio Channels')) or 0, 'Audio Ch')
    require(channels in (0, 1, 2), f'{path}: only silent, mono, or stereo source audio is supported; conform first.')
    return {'fps': fps, 'frames': int(frames), 'audioChannels': int(channels), 'path': path}


def verify_timeline(timeline, data, media):
    require(number(timeline.GetStartFrame(), 'timeline start') == 0, 'Timeline origin is not zero.')
    for key, expected in (('timelineFrameRate', data['fps']), ('timelineResolutionWidth', data['canvas']['width']),
                          ('timelineResolutionHeight', data['canvas']['height'])):
        require(number(timeline.GetSetting(key), key) == expected, f'Timeline {key} readback mismatch.')
    actual = {}
    for track_type in ('video', 'audio'):
        items = []
        count = timeline.GetTrackCount(track_type)
        require(integer(count), f'Cannot inspect {track_type} tracks.')
        for track in range(1, count + 1):
            track_items = timeline.GetItemListInTrack(track_type, track)
            require(isinstance(track_items, list), f'Cannot read {track_type} track {track}.')
            items.extend(track_items)
        actual[track_type] = items
    videos = sorted(actual['video'], key=lambda item: item.GetStart())
    require(len(videos) == len(data['clips']), 'Video clip count readback mismatch.')

    def verify_item(item, clip):
        require(number(item.GetStart(), 'clip start') == clip['recordFrame'], 'Clip position readback mismatch.')
        require(number(item.GetDuration(), 'clip duration') == clip['durationFrames'], 'Clip duration readback mismatch.')
        require(number(item.GetEnd(), 'clip end') == clip['recordFrame'] + clip['durationFrames'], 'Clip end readback mismatch.')
        source = item.GetMediaPoolItem()
        require(source is not None, 'Cannot read clip source.')
        require(os.path.realpath(source.GetClipProperty('File Path')) == os.path.realpath(clip['path']), 'Clip source path readback mismatch.')
        require(number(item.GetLeftOffset(), 'source offset') == frame(clip['sourceInSeconds'], data['fps']),
                'Source trim readback mismatch.')

    for item, clip in zip(videos, data['clips']):
        verify_item(item, clip)
    # Mono/stereo sources must each produce exactly one native audio item.
    audio_expected = {clip['recordFrame']: clip for clip in data['clips']
                      if not clip['muted'] and media[clip['path']][1]['audioChannels'] > 0}
    found = set()
    for item in actual['audio']:
        start = number(item.GetStart(), 'audio start')
        require(start in audio_expected, 'Unexpected audio on muted/silent clip or wrong audio placement.')
        require(start not in found, 'Duplicate audio item readback; unsupported audio mapping.')
        verify_item(item, audio_expected[start])
        found.add(start)
    require(found == set(audio_expected), 'Missing native audio in timeline readback.')
    return {'videoClips': len(videos), 'audioItems': len(actual['audio']), 'totalFrames': data['totalFrames']}


def apply_manifest(data, report, connector=connect_resolve):
    # This is deliberately repeated for callers using this module directly.
    validate_manifest(data)
    report['phase'] = 'connect'
    resolve = connector()
    manager = resolve.GetProjectManager()
    require(manager is not None, 'Resolve project manager is unavailable.')
    project_name = 'HigsGen-' + re.sub(r'[^\w -]', '_', data['name'])[:50] + '-' + uuid.uuid4().hex[:12]
    report['phase'] = 'create-project'
    project = manager.CreateProject(project_name)
    require(project is not None, 'Could not create dedicated Resolve project.')
    report.update(projectName=project_name, partial=True, importedMedia=0, appendedClips=0)
    report['phase'] = 'project-settings'
    for key, value in (('timelineFrameRate', data['fps']), ('timelineResolutionWidth', data['canvas']['width']),
                       ('timelineResolutionHeight', data['canvas']['height'])):
        require(project.SetSetting(key, str(value)), f'Cannot set {key}.')
        require(number(project.GetSetting(key), key) == value, f'Project {key} readback mismatch.')
    pool = project.GetMediaPool()
    require(pool is not None, 'Media pool is unavailable.')
    media = {}
    report['phase'] = 'import-and-inspect-media'
    for clip in data['clips']:
        path = clip['path']
        if path not in media:
            imported = pool.ImportMedia([path])
            require(isinstance(imported, list) and len(imported) == 1, f'Could not import exactly one media item: {path}')
            report['importedMedia'] += 1
            metadata = inspect_media(imported[0], path, data)
            media[path] = (imported[0], metadata)
        require(frame(clip['sourceOutSeconds'], data['fps']) <= media[path][1]['frames'],
                f'{clip["sceneId"]}: trim exceeds measured source length.')
    report['media'] = [value[1] for value in media.values()]
    report['phase'] = 'create-timeline'
    timeline = pool.CreateEmptyTimeline(data['name'][:100] + f' r{data["revision"]}')
    require(timeline is not None, 'Could not create timeline.')
    require(project.SetCurrentTimeline(timeline), 'Could not select new timeline.')
    require(timeline.SetStartTimecode('00:00:00:00'), 'Could not set zero timeline origin.')
    require(number(timeline.GetStartFrame(), 'timeline start') == 0, 'Timeline origin is not zero.')
    report['phase'] = 'append-clips'
    for clip in data['clips']:
        info = {'mediaPoolItem': media[clip['path']][0],
                'startFrame': frame(clip['sourceInSeconds'], data['fps']),
                # Resolve AppendToTimeline uses an inclusive last source frame.
                'endFrame': frame(clip['sourceOutSeconds'], data['fps']) - 1,
                'recordFrame': clip['recordFrame'], 'trackIndex': 1}
        if clip['muted']:
            info['mediaType'] = 1
        require(pool.AppendToTimeline([info]), f'Append failed: {clip["sceneId"]}')
        report['appendedClips'] += 1
    report['phase'] = 'verify-readback'
    report['verification'] = verify_timeline(timeline, data, media)
    report['checks'] = {'readback': 'checked', 'visual': 'unverified'}
    report['phase'] = 'save-project'
    require(manager.SaveProject(), 'Readback passed but saving the new project failed.')
    report.update(ok=True, partial=False, phase='complete', applied=True)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('manifest', type=Path)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--check', action='store_true', help='Offline validation only (default).')
    mode.add_argument('--apply', action='store_true', help='Create a NEW Resolve project and verify the assembled cuts.')
    parser.add_argument('--report', type=Path, help='Write JSON report to a new file; existing files are never overwritten.')
    args = parser.parse_args(argv)
    report = {'ok': False, 'applied': False, 'partial': False, 'mode': 'apply' if args.apply else 'check',
              'phase': 'validate', 'integrationStatus': 'experimental',
              'checks': {'readback': 'not-run', 'visual': 'unverified'}}
    report_file = None
    try:
        if args.report:
            report_file = args.report.open('x', encoding='utf-8')
        data = validate_manifest(json.loads(args.manifest.read_text(encoding='utf-8')))
        report.update(name=data['name'], revision=data['revision'], warnings=data['warnings'])
        with contextlib.redirect_stdout(sys.stderr):
            if args.apply:
                apply_manifest(data, report)
            else:
                report.update(ok=True, phase='offline-check-complete',
                              note='Manifest and local paths validated; media metadata and Resolve behavior require --apply.')
    except (Exception, KeyboardInterrupt) as exc:
        report.update(ok=False, error=str(exc) or type(exc).__name__)
        if report.get('projectName'):
            report['recovery'] = 'The dedicated project was left in Resolve and may contain partial work. Inspect it manually; no project was deleted.'
    output = json.dumps(report, ensure_ascii=False, indent=2)
    if report_file:
        try:
            report_file.write(output + '\n')
        except OSError as exc:
            report.update(ok=False, reportError=str(exc))
            output = json.dumps(report, ensure_ascii=False, indent=2)
        finally:
            report_file.close()
    print(output)
    return 0 if report['ok'] else 1


if __name__ == '__main__':
    sys.exit(main())
