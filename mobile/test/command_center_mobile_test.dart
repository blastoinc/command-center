import 'package:command_center_mobile/l10n/app_localizations.dart';
import 'package:command_center_mobile/models/control.dart';
import 'package:command_center_mobile/screens/calm_home_screen.dart';
import 'package:command_center_mobile/screens/car_play_screen.dart';
import 'package:command_center_mobile/services/car_play_voice_controller.dart';
import 'package:command_center_mobile/services/control_plane_client.dart';
import 'package:command_center_mobile/services/guards.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

class FakeClient extends ControlPlaneClient {
  FakeClient() : super(Uri.https('example.invalid'), () async => '');
  final paths = <String>[];
  @override
  Stream<void> changes() => const Stream<void>.empty();

  @override
  Future<Json> call(String path, {Json? body, String surface = 'mobile'}) async {
    paths.add(path);
    if (surface == 'carplay') return {'parked': true};
    return {
      'modules': {'standards': ['pulse'], 'bots': false, 'chief': true},
      'me': {'tenant_id': 'a', 'role': 'owner', 'account': true,
        'permissions': ['attention:read', 'chief_of_staff:tier0', 'standards:read']},
      'summary': {'pulse': {'hard_drift': 0}},
      'warnings': <int>[],
    };
  }
}

Widget app(Widget screen) => MaterialApp(
  localizationsDelegates: AppLocalizations.localizationsDelegates,
  supportedLocales: AppLocalizations.supportedLocales,
  home: screen,
);

void main() {
  test('Astra pin rejects substitution at runtime', () {
    final guard = AstraEnforcementGuard();
    guard.verify({'model_id': 'astra-6.3-ultra'});
    expect(() => guard.verify({'model_id': 'other'}), throwsStateError);
  });
  test('tenant, product, store and team constraints intersect', () {
    final guard = RbacGuard(Principal({
      'tenant_id': 'a', 'role': 'viewer', 'permissions': ['bots:read'],
      'store_ids': ['4'], 'team_ids': ['red'], 'product_scopes': ['pulse'],
    }));
    final row = <String, dynamic>{'tenant_id': 'a', 'store_ids': ['4'],
      'team_ids': ['red'], 'product_scope': ['pulse']};
    expect(guard.allows(Permission.botsRead, row), isTrue);
    expect(guard.allows(Permission.approve, row), isFalse);
    for (final change in [
      {'tenant_id': 'b'}, {'store_ids': ['7']}, {'team_ids': ['blue']}, {'product_scope': ['vibe']},
    ]) {
      expect(guard.allows(Permission.botsRead, {...row, ...change}), isFalse);
    }
  });
  test('compound standard with range and negation', () {
    const rule = StandardRule({
      'enforcement_mode': 'enforce',
      'rules_payload': {'all': [
        {'field': 'x', 'op': 'range', 'value': [0, 4]},
        {'not': {'field': 'name', 'op': 'regex', 'value': '^no'}},
      ]},
    });
    expect(rule.evaluate({'x': 2, 'name': 'yes'}), Drift.compliant);
    expect(rule.evaluate({'x': 6, 'name': 'yes'}), Drift.hardDrift);
    expect(rule.evaluate(null), Drift.stale);
  });
  testWidgets('nothing forced on a single product home', (tester) async {
    await tester.pumpWidget(app(CalmHomeScreen(FakeClient())));
    await tester.pumpAndSettle();
    expect(find.textContaining('Pulse'), findsOneWidget);
    expect(find.textContaining(RegExp('vibe', caseSensitive: false)), findsNothing);
    expect(find.text('Bot Roster'), findsNothing);
    expect(find.text('All clear'), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
  });
  testWidgets('eyes-free triggers park high impact work', (tester) async {
    final client = FakeClient();
    final spoken = <String>[];
    final t = await AppLocalizations.delegate.load(const Locale('en'));
    final voice = CarPlayVoiceController(client, t, (s) async { spoken.add(s); }, () async => 'Publish');
    await tester.pumpWidget(app(CarPlayScreen(CarPlayTemplateController(voice, []))));
    expect(find.byType(TextField), findsNothing);
    expect(find.byType(FilledButton), findsNWidgets(3));
    await tester.tap(find.text(t.voice));
    await tester.pumpAndSettle();
    expect(spoken.last, t.parked);
    expect(client.paths, ['/chief-of-staff/turn']);
    await voice.respond({'confirmation': {'tier': 2}});
    expect(client.paths, hasLength(1));
    client.close();
  });
}
