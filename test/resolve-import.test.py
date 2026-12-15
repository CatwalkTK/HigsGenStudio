"""Offline/mock contract tests. These do not certify the actual Resolve integration."""
import contextlib
import importlib.util
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch

spec = importlib.util.spec_from_file_location('resolve_import', Path(__file__).resolve().parents[1] / 'scripts/resolve-import.py')
importer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(importer)


class Media:
    def __init__(self, path):
        self.props = {'File Path': path, 'FPS': '24', 'Frames': '240', 'Resolution': '1920x1080', 'Audio Ch': '2'}

    def GetClipProperty(self, key=None):
        return self.props if key is None else self.props.get(key)


class Item:
    def __init__(self, info):
        self.info = info.copy()

    def GetStart(self):
        return self.info['recordFrame']

    def GetDuration(self):
        return self.info['endFrame'] - self.info['startFrame'] + 1

    def GetEnd(self):
        return self.GetStart() + self.GetDuration()

    def GetLeftOffset(self):
        return self.info['startFrame']

    def GetMediaPoolItem(self):
        return self.info['mediaPoolItem']


class Timeline:
    def __init__(self):
        self.video, self.audio = [], []

    def SetStartTimecode(self, timecode):
        return timecode == '00:00:00:00'

    def GetSetting(self, key):
        return {'timelineFrameRate': '24', 'timelineResolutionWidth': '1920', 'timelineResolutionHeight': '1080'}[key]

    def GetStartFrame(self):
        return 0

    def GetTrackCount(self, track_type):
        return 1

    def GetItemListInTrack(self, track_type, track):
        return getattr(self, track_type)


class Pool:
    def __init__(self, path):
        self.media = Media(path)
        self.timeline = None
        self.calls = []
        self.corrupt = None
        self.drop_audio = False

    def ImportMedia(self, paths):
        self.calls.append(('import', paths))
        return [self.media]

    def CreateEmptyTimeline(self, name):
        self.calls.append(('timeline', name))
        self.timeline = Timeline()
        return self.timeline

    def AppendToTimeline(self, infos):
        self.calls.append(('append', infos))
        info = infos[0].copy()
        if self.corrupt:
            info[self.corrupt] += 1
        item = Item(info)
        self.timeline.video.append(item)
        if info.get('mediaType') != 1 and not self.drop_audio and self.media.props['Audio Ch'] != '0':
            self.timeline.audio.append(Item(info))
        return [item]


class ImportTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.path = Path(self.temp.name) / 'clip.mp4'
        self.path.write_bytes(b'mock media; not a real video')
        self.data = {'schemaVersion': 1, 'kind': 'higsgen-resolve-assembly', 'name': 'Test', 'revision': 2,
                     'fps': 24, 'canvas': {'width': 1920, 'height': 1080}, 'totalFrames': 48,
                     'clips': [self.clip('first', 0, False), self.clip('second', 24, True)],
                     'warnings': [], 'blockers': [], 'sourceTimeline': {}}
        self.pool = Pool(str(self.path))
        self.project = Mock()
        settings = {}
        self.project.SetSetting.side_effect = lambda key, value: settings.setdefault(key, value) is not None
        self.project.GetSetting.side_effect = lambda key: settings.get(key)
        self.project.GetMediaPool.return_value = self.pool
        self.project.SetCurrentTimeline.return_value = True
        self.manager = Mock()
        self.manager.CreateProject.return_value = self.project
        self.manager.SaveProject.return_value = True
        self.resolve = Mock()
        self.resolve.GetProjectManager.return_value = self.manager
        self.connector = Mock(return_value=self.resolve)
        self.report = {'ok': False, 'applied': False}

    def clip(self, scene_id, record, muted):
        return {'sceneId': scene_id, 'name': scene_id, 'path': str(self.path), 'sourceInSeconds': 1,
                'sourceOutSeconds': 2, 'recordFrame': record, 'durationFrames': 24, 'muted': muted}

    def apply(self):
        importer.apply_manifest(self.data, self.report, self.connector)

    def test_cut_assembly_uses_inclusive_out_and_native_audio_then_readback(self):
        self.apply()
        self.assertTrue(self.report['ok'])
        self.assertFalse(self.report['partial'])
        self.assertEqual(self.report['checks'], {'readback': 'checked', 'visual': 'unverified'})
        self.assertEqual(self.report['verification']['videoClips'], 2)
        self.assertEqual(self.report['verification']['audioItems'], 1)
        appends = [call[1][0] for call in self.pool.calls if call[0] == 'append']
        self.assertEqual((appends[0]['startFrame'], appends[0]['endFrame']), (24, 47))
        self.assertNotIn('mediaType', appends[0])
        self.assertEqual(appends[1]['mediaType'], 1)
        self.manager.CreateProject.assert_called_once()
        self.assertTrue(self.manager.CreateProject.call_args.args[0].startswith('HigsGen-Test-'))
        self.manager.GetCurrentProject.assert_not_called()
        self.manager.DeleteProject.assert_not_called()
        self.manager.SaveProject.assert_called_once()

    def test_invalid_manifests_fail_before_connection(self):
        for mutate in [lambda d: d['blockers'].append('Unsupported overlay'),
                       lambda d: d['clips'][0].update(path='/missing/clip.mp4'),
                       lambda d: d['clips'][1].update(recordFrame=23),
                       lambda d: d['clips'][0].update(sourceInSeconds=0.01),
                       lambda d: d.update(totalFrames=49),
                       lambda d: d.update(fps=23.976)]:
            with self.subTest(mutate=mutate):
                data = json.loads(json.dumps(self.data))
                mutate(data)
                with self.assertRaises(importer.ImportFailure):
                    importer.apply_manifest(data, {}, self.connector)
        self.connector.assert_not_called()

    def test_empty_media_fails_before_connection(self):
        self.path.write_bytes(b'')
        with self.assertRaisesRegex(importer.ImportFailure, 'media file is empty'):
            self.apply()
        self.connector.assert_not_called()

    def test_media_mismatches_leave_named_new_project_without_timeline(self):
        for key, value in [('FPS', '30'), ('Resolution', '1080x1920'), ('Frames', '25'), ('Audio Ch', 'invalid'), ('Audio Ch', '6')]:
            with self.subTest(key=key):
                previous = self.pool.media.props[key]
                self.pool.media.props[key] = value
                with self.assertRaises(importer.ImportFailure):
                    self.apply()
                self.assertTrue(self.report['partial'])
                self.assertIn('projectName', self.report)
                self.assertIsNone(self.pool.timeline)
                self.pool.media.props[key] = previous
        self.manager.SaveProject.assert_not_called()
        self.manager.DeleteProject.assert_not_called()

    def test_readback_rejects_wrong_source_offset_position_or_duration(self):
        for key in ('startFrame', 'endFrame', 'recordFrame'):
            with self.subTest(key=key):
                self.pool.corrupt = key
                with self.assertRaises(importer.ImportFailure):
                    self.apply()
                self.assertEqual(self.report['phase'], 'verify-readback')
                self.assertFalse(self.report['ok'])
        self.manager.SaveProject.assert_not_called()

    def test_readback_requires_native_audio(self):
        self.pool.drop_audio = True
        with self.assertRaisesRegex(importer.ImportFailure, 'Missing native audio'):
            self.apply()
        self.manager.SaveProject.assert_not_called()

    def test_silent_source_is_allowed(self):
        self.pool.media.props['Audio Ch'] = '0'
        self.apply()
        self.assertEqual(self.report['verification']['audioItems'], 0)

    def test_save_failure_preserves_partial_state_after_verified_assembly(self):
        self.manager.SaveProject.return_value = False
        with self.assertRaisesRegex(importer.ImportFailure, 'saving the new project failed'):
            self.apply()
        self.assertFalse(self.report['ok'])
        self.assertTrue(self.report['partial'])
        self.assertEqual(self.report['checks']['readback'], 'checked')
        self.manager.DeleteProject.assert_not_called()

    def test_readback_rejects_wrong_source_file(self):
        self.apply()
        wrong_media = Media('/wrong/source.mp4')
        self.pool.timeline.video[0].info['mediaPoolItem'] = wrong_media
        with self.assertRaisesRegex(importer.ImportFailure, 'source path readback mismatch'):
            importer.verify_timeline(self.pool.timeline, self.data, {str(self.path): (self.pool.media, {'audioChannels': 2})})

    def test_default_check_does_not_import_resolve(self):
        manifest = Path(self.temp.name) / 'manifest.json'
        manifest.write_text(json.dumps(self.data))
        output = io.StringIO()
        with patch.object(importer.importlib, 'import_module', side_effect=AssertionError('Resolve must not be imported')), contextlib.redirect_stdout(output):
            result = importer.main([str(manifest)])
        report = json.loads(output.getvalue())
        self.assertEqual(result, 0)
        self.assertTrue(report['ok'])
        self.assertFalse(report['applied'])
        self.assertEqual(report['phase'], 'offline-check-complete')

    def test_report_path_is_exclusive_before_any_apply(self):
        existing = Path(self.temp.name) / 'report.json'
        existing.write_text('keep me')
        output = io.StringIO()
        with patch.object(importer, 'apply_manifest') as apply, contextlib.redirect_stdout(output):
            result = importer.main([str(self.path), '--apply', '--report', str(existing)])
        self.assertEqual(result, 1)
        apply.assert_not_called()
        self.assertEqual(existing.read_text(), 'keep me')
        self.assertFalse(json.loads(output.getvalue())['ok'])

    def test_cli_reports_partial_project_on_apply_failure(self):
        manifest = Path(self.temp.name) / 'manifest.json'
        manifest.write_text(json.dumps(self.data))
        def failure(data, report):
            report.update(projectName='HigsGen-Test-partial', partial=True)
            raise importer.ImportFailure('readback mismatch')
        output = io.StringIO()
        with patch.object(importer, 'apply_manifest', side_effect=failure), contextlib.redirect_stdout(output):
            result = importer.main([str(manifest), '--apply'])
        report = json.loads(output.getvalue())
        self.assertEqual(result, 1)
        self.assertTrue(report['partial'])
        self.assertIn('no project was deleted', report['recovery'])


if __name__ == '__main__':
    unittest.main()
