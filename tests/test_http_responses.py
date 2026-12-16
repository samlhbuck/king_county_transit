import unittest
from unittest.mock import Mock, patch

import app


class ResponseTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        # Capture the real handler without opening a port or reading transit data.
        with (patch('sys.argv', ['app.py']), patch.object(app, 'ThreadingHTTPServer') as server,
              patch.object(app, 'route_catalog', return_value=[]),
              patch.object(app, 'build_dashboard_data', return_value={}),
              patch.object(app, 'database_path', return_value=None)):
            app.main()
            cls.handler_type = server.call_args.args[1]

    def setUp(self):
        self.handler = self.handler_type.__new__(self.handler_type)
        self.handler.path = '/api/data'
        self.handler.send_response = Mock()
        self.handler.send_header = Mock()
        self.handler.end_headers = Mock()
        self.handler.wfile = Mock()
        self.handler.close_connection = False

    def test_client_disconnect_does_not_start_second_response(self):
        self.handler.wfile.write.side_effect = BrokenPipeError()
        self.handler.do_GET()
        self.handler.send_response.assert_called_once_with(200)
        self.assertTrue(self.handler.close_connection)

    def test_disconnect_while_sending_error_headers(self):
        self.handler.path = '/api/context-routes'
        self.handler.end_headers.side_effect = ConnectionResetError()
        with patch.object(app, 'cached_context_routes', side_effect=OSError()):
            self.handler.do_GET()
        self.handler.send_response.assert_called_once_with(503)
        self.handler.wfile.write.assert_not_called()
        self.assertTrue(self.handler.close_connection)

    def test_upstream_disconnect_still_returns_safe_error(self):
        self.handler.path = '/api/context-routes'
        with patch.object(app, 'cached_context_routes', side_effect=BrokenPipeError('private URL')):
            self.handler.do_GET()
        self.handler.send_response.assert_called_once_with(503)
        self.assertNotIn(b'private URL', self.handler.wfile.write.call_args.args[0])
