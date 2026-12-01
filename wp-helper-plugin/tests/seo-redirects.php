<?php
// Site-wide Yoast SEO, redirect export and /info against WordPress-shaped stubs.
define( 'ABSPATH', __DIR__ );
define( 'WPSEO_VERSION', '22.0' );
define( 'TYPEROLL_HELPER_VERSION', 'test' );

$GLOBALS['tr_options'] = array(
	'wpseo_titles' => array( 'separator' => 'sc-dash', 'company_name' => 'Example AB' ),
	// Yoast keeps social profiles in `wpseo_social`; `wpseo` holds unrelated settings.
	'wpseo'        => array( 'facebook_site' => 'https://wrong.example/' ),
	'wpseo_social' => array(
		'facebook_site'     => 'https://facebook.com/example',
		'og_default_image'  => 'https://source.example/og.png',
		'other_social_urls' => array( 'https://linkedin.com/company/example', 42 ),
	),
);
$GLOBALS['tr_meta'] = array(
	10 => array( '_redirect_rule_from' => array( '/old-(.*)' ), '_redirect_rule_to' => array( '/new' ), '_redirect_rule_status_code' => array( '301' ), '_redirect_rule_from_regex' => array( '1' ) ),
);

function get_option( $name, $default = false ) { return $GLOBALS['tr_options'][ $name ] ?? $default; }
function get_post_meta( $id, $key, $single = false ) { return $GLOBALS['tr_meta'][ $id ][ $key ][0] ?? ''; }
function post_type_exists( $type ) { return $type === 'redirect_rule'; }
function get_posts( $args ) { return array( (object) array( 'ID' => 10 ) ); }
function get_bloginfo( $key ) { return $key === 'admin_email' ? 'owner@example.test' : "bloginfo:$key"; }
function home_url( $path ) { return 'https://source.example' . $path; }
function get_theme_mod( $key ) { return 0; }
function rest_ensure_response( $value ) { return $value; }

class Fake_WPDB {
	public $prefix = 'wp_';
	public function prepare( $query, $arg ) { return $query; }
	public function get_var( $query ) { return 'wp_redirection_items'; }
	public function get_results( $query ) {
		return array(
			(object) array( 'url' => '/plain', 'regex' => '0', 'action_type' => 'url', 'action_data' => '/target', 'action_code' => '301', 'match_type' => 'url', 'status' => 'enabled' ),
			(object) array( 'url' => '/blog/(.*)', 'regex' => '1', 'action_type' => 'url', 'action_data' => '/news/$1', 'action_code' => '301', 'match_type' => 'url', 'status' => 'enabled' ),
			(object) array( 'url' => '/gone', 'regex' => '0', 'action_type' => 'error', 'action_data' => '', 'action_code' => '410', 'match_type' => 'url', 'status' => 'enabled' ),
			(object) array( 'url' => '/account', 'regex' => '0', 'action_type' => 'url', 'action_data' => 'a:2:{s:9:"logged_in";s:3:"/in";}', 'action_code' => '302', 'match_type' => 'login', 'status' => 'enabled' ),
		);
	}
}
$GLOBALS['wpdb'] = new Fake_WPDB();

class Typeroll_Helper_ACF { public static function is_active() { return false; } }

require __DIR__ . '/../includes/class-seo.php';
require __DIR__ . '/../includes/class-redirects.php';
require __DIR__ . '/../includes/class-rest-api.php';

function check( $condition, $message ) {
	if ( ! $condition ) throw new Exception( $message );
}

// Yoast site-wide social settings come from `wpseo_social`.
$seo = Typeroll_Helper_SEO::site_wide();
check( $seo['plugin'] === 'yoast', 'Yoast not detected' );
check( $seo['site']['social']['facebook'] === 'https://facebook.com/example', 'Facebook profile not read from wpseo_social' );
check( $seo['site']['social']['twitter'] === null, 'Missing twitter_site must be null' );
check( $seo['site']['default_og_image'] === 'https://source.example/og.png', 'Default OG image not read from wpseo_social' );
check( $seo['site']['organization']['same_as'] === array( 'https://facebook.com/example', 'https://linkedin.com/company/example' ), 'same_as: ' . json_encode( $seo['site']['organization']['same_as'] ) );
$GLOBALS['tr_options']['wpseo_social']['twitter_site'] = '@example';
$seo = Typeroll_Helper_SEO::site_wide();
check( $seo['site']['social']['twitter'] === '@example', 'twitter_site not exported' );
check( in_array( 'https://twitter.com/example', $seo['site']['organization']['same_as'], true ), 'Twitter profile missing from same_as' );

// Redirects carry what a static redirect cannot represent.
$result = Typeroll_Helper_Redirects::collect();
$by_from = array();
foreach ( $result['redirects'] as $row ) $by_from[ $row['from'] ] = $row;
check( $by_from['/plain']['regex'] === false && $by_from['/plain']['action_type'] === 'url' && $by_from['/plain']['match_type'] === 'url', 'Plain Redirection rule changed' );
check( $by_from['/blog/(.*)']['regex'] === true, 'Redirection regex flag missing' );
check( $by_from['/gone']['action_type'] === 'error' && $by_from['/gone']['status_code'] === 410, 'Redirection error action missing' );
check( $by_from['/account']['match_type'] === 'login', 'Redirection match type missing' );
check( $by_from['/old-(.*)']['regex'] === true && $by_from['/old-(.*)']['source'] === 'safe-redirect-mgr', 'Safe Redirect Manager regex flag missing' );

// /info does not expose the administrator e-mail.
$info = Typeroll_Helper_Rest_API::route_info( null );
check( ! array_key_exists( 'admin_email', $info ) && strpos( json_encode( $info ), 'owner@example.test' ) === false, '/info exposes admin_email' );
check( $info['plugin_version'] === 'test' && $info['url'] === 'https://source.example/', '/info lost its fields' );

echo "SEO, redirects and /info passed.\n";
